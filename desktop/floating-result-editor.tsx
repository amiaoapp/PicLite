import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Crop, DotsThree } from "@phosphor-icons/react";
import { Icon } from "./clop-icons";
import { FloatingPreviewImage } from "./floating-preview-image";
import type { ImageFormat, Language, OptimisationPreset, PicLiteBridge } from "./clop-types";
import type { VideoOutputFormat } from "../app/video-formats";
import { tr } from "./clop-store";
import { editorCompressionSettings } from "./floating-editor-model";
import "./floating-result-editor.css";
import "./floating-adaptive.css";

type Actions={quality:()=>void;save:()=>void};
type Props={
  api:PicLiteBridge;path?:string;preview?:string;width?:number;height?:number;
  mediaKind?:"image"|"video";videoFormat?:VideoOutputFormat;
  onCover?:()=>void;pageControl?:ReactNode;filename:string;language:Language;format?:string;quality:number;
  renderPreview:(actions:Actions)=>ReactNode;renderMenu:(actions:Actions)=>ReactNode;disabled?:boolean;
  process?:(settings:Partial<OptimisationPreset>,source?:string)=>Promise<void>;
  processVideo?:(quality:number,format:VideoOutputFormat)=>Promise<void>;
  updateFormat:(format:ImageFormat)=>void;
  updateVideoFormat?:(format:VideoOutputFormat)=>void;
  dismiss:()=>void;
  notify:(message:string,tone?:"error"|"success")=>void;
};

export function FloatingResultEditor(p:Props){
  const isVideo=p.mediaKind==="video";
  const [qualityMode,setQualityMode]=useState(false),[menu,setMenu]=useState(false),[busy,setBusy]=useState(false);
  const [quality,setQuality]=useState(p.quality);
  const [format,setFormat]=useState<ImageFormat>(["jpeg","png","webp"].includes(p.format||"")?p.format as ImageFormat:"keep");
  const [videoFormat,setVideoFormat]=useState<VideoOutputFormat>(["mp4","webm","gif"].includes(p.videoFormat||"")?p.videoFormat as VideoOutputFormat:"keep");
  const root=useRef<HTMLDivElement>(null),trigger=useRef<HTMLButtonElement>(null),panel=useRef<HTMLElement>(null),running=useRef(false);
  const t=(zh:string,en:string)=>tr(p.language,zh,en);
  const canEdit=!!p.path&&!!p.process&&!p.disabled&&!isVideo;
  useEffect(()=>{
    if(!qualityMode&&!menu)return;
    panel.current?.querySelector<HTMLElement>('button:not(:disabled),input')?.focus();
    const outside=(event:PointerEvent)=>{if(!root.current?.contains(event.target as Node))setMenu(false);};
    document.addEventListener('pointerdown',outside);return()=>document.removeEventListener('pointerdown',outside);
  },[qualityMode,menu]);
  useEffect(()=>{const blur=()=>setMenu(false);window.addEventListener('blur',blur);return()=>window.removeEventListener('blur',blur);},[]);
  const close=()=>{if(running.current)return;setQualityMode(false);setMenu(false);trigger.current?.focus();};
  const run=async(action:()=>Promise<unknown>)=>{
    if(running.current)return;running.current=true;setBusy(true);
    try{await action();}catch(error){p.notify(error instanceof Error?error.message:String(error),'error');}
    finally{running.current=false;setBusy(false);}
  };
  const save=()=>run(async()=>{
    if(!p.path)return;const folder=await p.api.selectFolder('export');if(!folder)return;
    const output=await p.api.saveFloatingResult(p.path,folder);p.notify(t('已保存副本：','Copy saved: ')+output);setMenu(false);
  });
  const crop=()=>run(async()=>{
    if(!p.path||!p.process||isVideo)return;setMenu(false);
    const output=await p.api.openCropEditor(p.path);
    if(output)await p.process(editorCompressionSettings(quality,format),output);
  });
  const apply=()=>run(async()=>{
    if(isVideo) await p.processVideo?.(quality,videoFormat);
    else await p.process?.(editorCompressionSettings(quality,format));
    setQualityMode(false);
  });
  const actions={quality:()=>{setQuality(p.quality);setFormat(["jpeg","png","webp"].includes(p.format||"")?p.format as ImageFormat:"keep");setVideoFormat(["mp4","webm","gif"].includes(p.videoFormat||"")?p.videoFormat as VideoOutputFormat:"keep");setMenu(false);setQualityMode(true);},save:()=>void save()};
  const Preview=p.renderPreview,Menu=p.renderMenu;
  return <div ref={root} className={`floating-card-content ${qualityMode?'is-editing':''} ${p.preview?'has-preview':''} ${isVideo?'is-video':''}`} data-interacting={qualityMode||menu||busy}
    onPointerLeave={()=>{if(!qualityMode&&!busy){setMenu(false);if(!trigger.current?.matches(':focus-visible'))trigger.current?.blur();}}}
    onKeyDown={event=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();close();}}}
    onContextMenu={event=>{event.preventDefault();event.stopPropagation();if(!busy)setMenu(true);}}>
    {!qualityMode && p.preview && <div className="floating-card-image"><FloatingPreviewImage src={p.preview} alt={p.filename} width={p.width} height={p.height}/></div>}
    <header className="floating-card-header" onPointerDown={event=>event.stopPropagation()}>
      <button data-action="dismiss" className="floating-card-icon" aria-label={t('移除','Dismiss')} title={t('移除','Dismiss')} disabled={busy} onClick={event=>{event.stopPropagation();p.dismiss();}}><Icon name="close"/></button>
      <span>{qualityMode?t('压缩质量','Compression quality'):p.pageControl}</span>
      <button ref={trigger} data-action="more" className="floating-card-icon" aria-label={t('更多操作','More actions')} title={t('更多操作','More actions')} aria-haspopup="menu" aria-expanded={menu} disabled={busy} onClick={event=>{event.stopPropagation();setMenu(!menu);}}><DotsThree weight="bold"/></button>
    </header>
    <div className="floating-card-body">
      {!qualityMode?<Preview {...actions}/>:<section ref={panel} className="floating-editor-panel mode-quality" aria-label={t('压缩质量','Compression quality')} onClick={event=>event.stopPropagation()} onPointerDown={event=>event.stopPropagation()} onWheel={event=>event.stopPropagation()}>
        <div className="floating-editor-parameters"><div className="floating-quality-preview">{p.preview&&<img src={p.preview} alt=""/>}<p>{t('调整编码质量，体积以处理结果为准。','Encoder quality; size is measured after processing.')}</p></div>
          <label className="floating-editor-quality"><span>{t('编码质量','Encoder quality')}<output>{quality}%</output></span><input aria-label={t('编码质量','Encoder quality')} type="range" min="1" max="100" value={quality} disabled={busy} onChange={event=>setQuality(Number(event.target.value))}/></label>
        </div>
        <footer className="floating-editor-footer"><button disabled={busy} onClick={close}>{t('取消','Cancel')}</button><button data-action="apply-edit" className="primary" disabled={busy} onClick={()=>void apply()}>{busy?t('处理中…','Processing…'):t('应用','Apply')}</button></footer>
      </section>}
    </div>
    <div className="floating-card-bottom" onPointerDown={event=>event.stopPropagation()} onClick={event=>event.stopPropagation()}>
      {!isVideo && <button data-action="crop" className="floating-card-icon crop-window-trigger" disabled={busy||!canEdit} aria-label={t('打开裁切编辑器','Open crop editor')} title={t('裁切与尺寸（独立窗口）','Crop and resize in a separate window')} onClick={()=>void crop()}><Crop/></button>}
      {!isVideo && <button data-action="cover" className="floating-card-icon crop-window-trigger cover-window-trigger" disabled={busy||!canEdit||!p.onCover} aria-label={t('按预设生成封面并压缩','Make and compress cover with saved preset')} title={t('按预设生成封面并压缩','Make and compress cover with saved preset')} onClick={()=>p.onCover?.()}><Icon name="image"/></button>}
      <div className="format-bar floating-card-formats" aria-label={t('输出格式','Output format')}>
        {isVideo
          ? (['keep','mp4','webm','gif'] as VideoOutputFormat[]).map(f=>{
              const active=qualityMode?videoFormat===f:(p.videoFormat||'keep')===f;
              const label=f==='keep'?'Auto':f==='mp4'?'MP4':f==='webm'?'WebM':'GIF';
              return <button key={f} data-format={f} disabled={busy||!p.path||p.disabled} className={active?'active':''} aria-pressed={active} onClick={()=>{setVideoFormat(f);if(!qualityMode)p.updateVideoFormat?.(f);}}>{label}</button>;
            })
          : (['keep','jpeg','webp','png'] as ImageFormat[]).map(f=><button key={f} data-format={f} disabled={busy||!p.path||p.disabled} className={(qualityMode?format===f:p.format===f)?'active':''} aria-pressed={qualityMode?format===f:p.format===f} onClick={()=>{setFormat(f);if(!qualityMode)p.updateFormat(f);}}>{f==='keep'?'Auto':f.toUpperCase()}</button>)}
      </div>
    </div>
    {menu&&<section ref={panel} className="floating-overflow-menu" role="menu" aria-label={t('结果操作','Result actions')} onPointerDown={event=>event.stopPropagation()} onClick={event=>{event.stopPropagation();if((event.target as HTMLElement).closest('button:not([data-action=save])'))setMenu(false);}} onWheel={event=>event.stopPropagation()} onKeyDown={event=>{
      if(!['ArrowDown','ArrowUp','Home','End'].includes(event.key))return;event.preventDefault();
      const buttons=[...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')],index=buttons.indexOf(document.activeElement as HTMLButtonElement);
      buttons[event.key==='Home'?0:event.key==='End'?buttons.length-1:(index+(event.key==='ArrowDown'?1:-1)+buttons.length)%buttons.length]?.focus();
    }}>
      <button data-action="save" role="menuitem" disabled={busy||!p.path||p.disabled} onClick={()=>void save()}><Icon name="save"/>{t('保存副本…','Save copy…')}</button><Menu {...actions}/>
    </section>}
  </div>;
}
