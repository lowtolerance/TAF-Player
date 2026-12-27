import {draw} from './vendor/src/ui/draw.js'
import {Waveform} from './vendor/src/ui/visualizations.js'
import {clip,measure} from './vendor/src/term/measure.js'
const clamp=(n,max)=>Math.max(0,Math.min(max,n))
const clock=t=>Math.floor(t/60)+':'+String(Math.floor(t%60)).padStart(2,'0')
export const supported=/\.(mp3|ogg|oga|flac|wav|mod|xm|s3m|it|tracker\.json)$/i
export class Deck{
  constructor(tracks,open,prefs={}){
    this.tracks=tracks
    this.open=open
    this.volume=prefs.volume??60
    this.repeat=prefs.repeat||'off'
    this.view=prefs.view||'spectrum'
    this.queue=(prefs.queue||[]).map(id=>tracks.find(t=>t.id===id)).filter(Boolean)
    this.generation=0
    this.stop()
  }
  preferences(){return {queue:this.queue.map(t=>t.id),volume:this.volume,repeat:this.repeat,view:this.view}}
  stop(){
    this.generation++
    this.output?.stop()
    this.output=this.current=null
    this.status='Stopped'
    this.time=this.length=0
    this.bars=[];this.wave=[]
  }
  play(track){
    if(!track)return
    this.stop()
    if(!this.open){this.status='Playback unavailable';return}
    this.current=track
    this.status='Loading'
    const gen=this.generation
    const update=event=>{
      if(gen!==this.generation)return
      if(event.error){this.stop();this.status='Playback failed';return}
      if(event.end){
        if(this.repeat==='one')this.play(track)
        else this.skip(1,true)
        return
      }
      if(['Playing','Paused','Loading'].includes(event.status))this.status=event.status
      for(const k of ['time','length'])if(Number.isFinite(event[k]))this[k]=clamp(event[k],86400)
      for(const k of ['bars','wave'])if(Array.isArray(event[k]))this[k]=event[k].slice(0,48).map(n=>Number.isFinite(n)?clamp(n,1):0)
    }
    try{this.output=this.open(track,update,this.volume)}
    catch{update({error:true})}
  }
  skip(step,auto=false){
    const list=this.queue.length?this.queue:this.tracks
    const i=list.indexOf(this.current)
    if(auto&&i===list.length-1&&this.repeat==='off')return this.stop()
    this.play(list[i<0?0:(i+step+list.length)%list.length])
  }
  toggle(fallback){
    if(!this.current)return this.play(fallback)
    if(this.status!=='Loading')this.output?.pause(this.status==='Playing')
  }
  setVolume(v){this.volume=clamp(v,100);this.output?.volume(this.volume)}
  seek(t){if(this.current&&!this.current.live)this.output?.seek(clamp(t,this.length||86400))}
  enqueue(t){
    if(!t)return
    const i=this.queue.indexOf(t)
    if(i>=0)this.queue.splice(i,1)
    else if(this.queue.length<128)this.queue.push(t)
  }
}
export async function player(ui){
  const {deck:d,read,save,background,check}=ui.services
  const ptr=read||ui.capabilities?.pointer===false?null:ui.openPointer?.()
  let i=0,queued=false,help=false,rev=0,layout='',stay=false
  const buttons=['Play','Pause','Prev','Next','Stop','Queue','List','View','Help','Back']
  try{
    for(;;){
      check?.()
      const {screen:b,cols:w,rows:h}=ui
      const caps=ui.capabilities
      const still=!!(ui.reducedMotion||caps?.reducedMotion||caps?.plain)
      const profile={encoding:caps?.encoding??'utf8',width:'grapheme'}
      const list=queued?d.queue:d.tracks
      const narrow=w<50||h<15
      const size=Math.max(3,Math.min(10,Math.floor(h/3))),height=Math.max(1,h-size-8)
      i=clamp(i,list.length-1)
      const top=Math.max(0,i-height+1),item=list[i],step=Math.floor(w/10)
      const put=(x,y,str,fg=7,bg=0)=>b.put(x,y,clip(measure(String(str).replace(/[\x00-\x1f\x7f-\x9f]/g,' '),profile),Math.max(0,w-x)),{fg,bg})
      const row=(y,str,fg=0,bg=11)=>{b.fill(0,y,w,1,' ',{bg});put(1,y,str,fg,bg)}
      b.clear();b.hideCursor()
      if(narrow)put(0,0,'Resize to 50x15 or Q to exit')
      else if(help){
        row(0,'TAF / PLAYER   Controls')
        const lines=['Enter play    Space pause / resume    S stop','N / P next or previous    Left / Right seek 5s',
          '+ / - volume    R repeat off / all / one','A add or remove selected track in playlist',
          still?'L switch library / playlist    Reduced motion':'L switch library / playlist    V visualizer',ptr?'Click a selected row to play or click the seek bar.':'Use arrows to select a track and Enter to play.',
          'Playlist order follows the order tracks were added.',
          'With an empty playlist the full library plays.',
          background?'B or Back keeps playback going. Q stops and exits.':'Q or Back stops playback and exits.',
          'Esc or ? closes help']
        lines.forEach((s,j)=>put(1,j+2,s,15))
      }else{
        row(0,'TAF / PLAYER     '+d.status+'    Vol '+d.volume+'%   Repeat '+d.repeat)
        row(1,d.current?.title||'Select a track and press Enter',15,4)
        if(!still&&d.view==='scope'){
          // Backends report unipolar levels. The shared waveform accepts signed PCM.
          draw(b,Waveform({x:1,y:2,w:w-2,h:size,bg:0,fg:11,
            samples:d.wave.map(level=>2*level-1)}))
        }else if(!still){
          for(let x=0;x<w-2;x+=2){
            const value=d.bars[Math.floor(x*d.bars.length/(w-2))]??0
            for(let j=0;j<Math.round(value*size);j++)b.set(1+x,size+1-j,'█',j>size*.75?12:j>size*.5?14:10,0)
          }
        }
        const pos=d.length?Math.round((w-1)*d.time/d.length):0
        row(size+2,'',7,8)
        b.fill(0,size+2,clamp(pos,w-1)+1,1,' ',{bg:11})
        put(1,size+3,clock(d.time)+' / '+(d.current?.live?'LIVE':d.length?clock(d.length):'--:--')+'     '+(still?'STILL':d.view)+'    '+(queued?'PLAYLIST':'LIBRARY')+' '+list.length,11)
        if(!list.length)put(1,size+5,queued?'Empty playlist. L library, A add.':'No supported audio files.',14)
        list.slice(top,top+height).forEach((t,j)=>{
          const sel=j+top===i,n=d.queue.indexOf(t)
          row(j+size+4,(d.current===t?'> ':'  ')+(n>=0?String(n+1):'-').padStart(3)+'  '+t.title,sel?0:15,sel?14:0)
        })
        row(h-3,'A queue  L list  R repeat  +/- vol  ? help',11,0)
        row(h-2,background?'B background   Q stop and exit':'Q stop and exit   Left / Right seek',7,1)
        buttons.forEach((v,j)=>put(j*step,h-1,(still&&v==='View'?'':v).slice(0,step).padEnd(step),0,j%2?7:11))
      }
      const shape=[w,h,top,help,queued,still].join()
      if(shape!==layout){layout=shape;rev++}
      if(ptr)ptr.flush(rev);else ui.flush()
      const ms=d.current?Math.max(still?1000:120,Math.ceil(1000/Math.max(1,ui.capabilities?.maxFPS ?? 10))):500
      const event=read?await read(ms):ptr?await ptr.read(ms):await ui.key(ms)
      if(!event)continue
      check?.()
      const k=event.key||event
      if(k.action&&(ui.cols!==w||ui.rows!==h||k.revision!=null&&k.revision!==rev))continue
      let c=k.ch?.toLowerCase()||k.name
      if(help){if(['escape','?','q'].includes(c)||k.action==='press')help=false;continue}
      if(narrow&&c!=='q')continue
      if(k.action==='wheel')c=k.deltaRows>0?'down':'up'
      else if(k.action==='press'&&k.button===0){
        if(k.row===h-1)c=['enter',' ','p','n','s','a','l','v','?','b'][Math.floor(k.col/step)]
        else if(k.row===size+2&&d.length)d.seek(d.length*k.col/(w-1))
        else if(k.row>=size+4&&k.row<size+4+height){
          const next=top+k.row-size-4
          if(list[next]){if(next===i)c='enter';i=next}
        }
      }
      if(c==='q'||c==='escape'||c==='b'){stay=!!background&&c==='b';return}
      if(c==='?')help=true
      if(c==='enter')d.play(item)
      if(c===' ')d.toggle(item)
      if(c==='s')d.stop()
      if(c==='n'||c==='p')d.skip(c==='n'?1:-1)
      if(c==='a')d.enqueue(item)
      if(c==='l'){queued=!queued;i=0}
      if(!still&&c==='v')d.view=d.view==='scope'?'spectrum':'scope'
      if(c==='r')d.repeat=({off:'all',all:'one',one:'off'})[d.repeat]
      if(c==='+'||c==='='||c==='-')d.setVolume(d.volume+(c==='-'?-5:5))
      if(c==='left'||c==='right')d.seek(d.time+(c==='left'?-5:5))
      const delta={up:-1,down:1,pageup:-height,pagedown:height,home:-Infinity,end:Infinity}[c]
      if(delta)i+=delta
    }
  }finally{
    ptr?.close()
    if(!stay)d.stop()
    await save?.(d.preferences())
  }
}
