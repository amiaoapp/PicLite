const SVG_NAMESPACE = "http://www.w3.org/2000/svg";
const KEYFRAME_METADATA = new Set(["offset", "computedOffset", "easing", "composite"]);
const MAX_DURATION_MS = 30_000;
const MIN_FRAME_MS = 50;
const MAX_FRAMES = 120;
const MAX_FRAME_PIXELS = 40 * 1024 * 1024;

type Dimensions = { width: number; height: number };
type SampledFrame = { data: Uint8Array; delay: number };

export async function sampleSvgAnimation(file: Blob, source: Dimensions, output: Dimensions): Promise<{ frames: SampledFrame[]; loop: boolean } | null> {
  const xml = new DOMParser().parseFromString(await file.text(), "image/svg+xml");
  const root = xml.documentElement;
  if (root.localName !== "svg" || xml.querySelector("parsererror")) throw new Error("SVG 文件无效");
  if (!root.querySelector("style,[style]") && !root.hasAttribute("style") && !root.querySelector("animate,animateTransform,animateMotion,set")) {
    return null;
  }
  const iframe = document.createElement("iframe");
  iframe.setAttribute("sandbox", "allow-same-origin");
  iframe.setAttribute("aria-hidden", "true");
  iframe.style.cssText = "position:fixed;left:-10000px;top:0;border:0;visibility:hidden";
  iframe.width = String(source.width);
  iframe.height = String(source.height);
  // Only the fixed scaffold is parsed as HTML. The SVG is imported as XML and
  // gets its own styles and timeline, with scripts and remote resources blocked.
  iframe.srcdoc = `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'"><style>body{margin:0}</style>`;
  const loaded = new Promise<void>(resolve => iframe.addEventListener("load", () => resolve(), { once: true }));
  document.body.append(iframe);

  try {
    await loaded;
    const doc = iframe.contentDocument;
    const view = iframe.contentWindow;
    if (!doc || !view) throw new Error("无法载入 SVG 动画");
    const svg = doc.importNode(root, true) as unknown as SVGSVGElement;
    if (svg.namespaceURI !== SVG_NAMESPACE) return null;
    svg.setAttribute("width", String(source.width));
    svg.setAttribute("height", String(source.height));
    doc.body.append(svg);
    const nodes = [svg, ...svg.querySelectorAll("*")];
    const indices = new Map(nodes.map((node, index) => [node, index]));
    const properties = new Map<number, Set<string>>();
    const animations: Animation[] = [];
    let duration = 0;
    let loop = false;
    for (const animation of svg.getAnimations({ subtree: true })) {
      const effect = animation.effect as KeyframeEffect | null;
      const target = effect?.target;
      const index = target ? indices.get(target) : undefined;
      if (!effect || index === undefined || animation.playState === "paused") continue;
      const { delay = 0, duration: cycle, iterations = 1, direction } = effect.getTiming();
      if (typeof cycle !== "number" || cycle <= 0 || iterations <= 0) continue;
      const infinite = iterations === Infinity;
      const cycles = infinite ? (direction === "alternate" || direction === "alternate-reverse" ? 2 : 1) : iterations;
      duration = Math.max(duration, Math.max(0, delay + cycle * cycles) + (infinite ? 0 : MIN_FRAME_MS));
      loop ||= infinite;
      const names = properties.get(index) ?? new Set<string>();
      for (const keyframe of effect.getKeyframes()) {
        for (const name of Object.keys(keyframe)) {
          if (!KEYFRAME_METADATA.has(name)) names.add(name.startsWith("--") ? name : name.replace(/[A-Z]/g, letter => "-" + letter.toLowerCase()));
        }
      }
      properties.set(index, names);
      animation.pause();
      animation.currentTime = 0;
      animations.push(animation);
    }
    if (!duration) {
      if (root.querySelector("animate,animateTransform,animateMotion,set")) throw new Error("网页端暂不支持将 SVG SMIL 动画导出为 GIF 或 WebP");
      return null;
    }

    const { width, height } = output;
    const frameLimit = Math.min(MAX_FRAMES, Math.floor(MAX_FRAME_PIXELS / (width * height)));
    if (frameLimit < 2) throw new Error("SVG 动画尺寸过大，请缩小输出尺寸");
    duration = Math.min(MAX_DURATION_MS, Math.max(20, Math.ceil(duration / 10) * 10));
    const interval = Math.min(duration / 2, Math.max(MIN_FRAME_MS, Math.ceil(duration / frameLimit / 10) * 10));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("无法创建 SVG 动画画布");
    const frames: SampledFrame[] = [];
    let previous: Uint32Array | undefined;
    const serializer = new XMLSerializer();
    for (let time = 0; time < duration; time += interval) {
      for (const animation of animations) animation.currentTime = time;
      const snapshot = svg.cloneNode(true) as SVGSVGElement;
      const copies = [snapshot, ...snapshot.querySelectorAll("*")];
      for (const [index, names] of properties) {
        const computed = view.getComputedStyle(nodes[index]);
        const style = (copies[index] as SVGElement).style;
        for (const name of names) {
          const value = computed.getPropertyValue(name);
          if (value) style.setProperty(name, value, "important");
        }
        style.setProperty("animation", "none", "important");
      }
      const url = URL.createObjectURL(new Blob([serializer.serializeToString(snapshot)], { type: "image/svg+xml" }));
      try {
        const image = new Image();
        image.src = url;
        await image.decode();
        context.clearRect(0, 0, width, height);
        context.drawImage(image, 0, 0, width, height);
      } finally { URL.revokeObjectURL(url); }

      const rgba = context.getImageData(0, 0, width, height).data;
      const pixels = new Uint32Array(rgba.buffer, rgba.byteOffset, rgba.byteLength / 4);
      // Round timestamps before differencing so GIF's centiseconds don't drift.
      const delay = Math.round(Math.min(time + interval, duration) / 10) * 10 - Math.round(time / 10) * 10;
      if (previous && pixels.every((pixel, index) => pixel === previous![index])) {
        frames[frames.length - 1].delay += delay;
        continue;
      }
      previous = pixels;
      const png = await new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error("SVG 动画帧编码失败")), "image/png"));
      frames.push({ data: new Uint8Array(await png.arrayBuffer()), delay });
    }
    if (frames.length < 2) throw new Error("SVG 动画没有产生不同画面的帧");
    return { frames, loop };
  } finally {
    iframe.remove();
  }
}
