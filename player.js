import {styleBars} from './chrome.js'
import {draw} from './vendor/src/ui/draw.js'
import {Waveform} from './vendor/src/ui/visualizations.js'
import {clip,measure} from './vendor/src/term/measure.js'
const clamp=(n,max)=>Math.max(0,Math.min(max,n))
const clock=t=>Math.floor(t/60)+':'+String(Math.floor(t%60)).padStart(2,'0')
const fold=text=>String(text).normalize('NFC').toLowerCase()
export const supported=/\.(mp3|ogg|oga|flac|wav|mod|xm|s3m|it|tracker\.json)$/i
export class Deck{
  queueLimit=128
  constructor(tracks,open,prefs={}){
    this.tracks=tracks
    this.open=open
    this.volume=Number.isFinite(prefs?.volume)?clamp(Math.round(prefs.volume),100):60
    this.repeat=['one','all'].includes(prefs?.repeat)?prefs.repeat:'off'
    this.view=prefs?.view==='scope'?'scope':'spectrum'
    this.queue=[]
    if(Array.isArray(prefs?.queue)){
      const available=new Map(tracks.map(t=>[t.id,t]))
      for(const id of prefs.queue){
        if(!available.has(id))continue
        this.queue.push(available.get(id))
        available.delete(id)
        if(this.queue.length===128)break
      }
    }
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
    try{
      const output=this.open(track,update,this.volume)
      // A host may reject playback synchronously before returning its handle.
      if(gen===this.generation)this.output=output
      else output?.stop()
    }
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
    else if(this.queue.length<this.queueLimit&&!this.queue.some(item=>item.id===t.id))this.queue.push(t)
  }
  move(t,step){
    const i=this.queue.indexOf(t),next=i+step
    if(i<0||Math.abs(step)!==1||next<0||next>=this.queue.length)return false
    this.queue.splice(i,1)
    this.queue.splice(next,0,t)
    return true
  }
}
export async function player(ui){
  const {deck:d,read,save,background,check}=ui.services
  const drag=ui.capabilities?.drag===true&&!read
  const ptr=read||ui.capabilities?.pointer===false?null:ui.openPointer?.({drag})
  let scrub
  let i=0,queued=false,help=false,rev=0,layout='',stay=false
  let query='',editing=null,notice='',revoked=false
  let matches,previousSource,previousQuery
  function verify(){
    try{check?.()}catch(error){revoked=true;throw error}
  }
  function filtered(source){
    if(!query)return source
    // On a long library, filter on edits rather than on every audio frame.
    if(source!==previousSource||previousQuery!==query){
      const needle=fold(query)
      matches=source.filter(t=>fold(t.title).includes(needle))
      previousSource=source
      previousQuery=query
    }
    return matches
  }
  const buttons=['Play','Pause','Prev','Next','Stop','Queue','List','View','Help','Back']
  try{
    for(;;){
      verify()
      const {screen:b,cols:w,rows:h}=ui
      const caps=ui.capabilities
      const still=!!(ui.reducedMotion||caps?.reducedMotion||caps?.plain||h<15||['slow','blocked'].includes(caps?.linkQuality))
      const profile={encoding:caps?.encoding??'utf8',width:'grapheme'}
      const source=queued?d.queue:d.tracks,list=filtered(source)
      const narrow=w<40||h<12
      const size=still||!d.current?0:Math.max(3,Math.min(10,Math.floor(h/3))),height=Math.max(1,h-size-7)
      i=clamp(i,list.length-1)
      const top=Math.max(0,i-height+1),item=list[i],step=Math.floor(w/10)
      const shape=[w,h,size,top,help,queued,!!editing,list.length,query,d.generation].join()
      if(shape!==layout){layout=shape;rev++;scrub=undefined}
      const put=(x,y,str,fg=7,bg=0)=>b.put(x,y,clip(measure(String(str).replace(/[\x00-\x1f\x7f-\x9f]/g,' '),profile),Math.max(0,w-x)),{fg,bg})
      const row=(y,str,fg=0,bg=11)=>{b.fill(0,y,w,1,' ',{bg});put(1,y,str,fg,bg)}
      b.clear();b.hideCursor()
      if(narrow)put(0,0,'Q exit / 40x12')
      else if(help){
        row(0,'TAF / PLAYER   Controls')
        const lines=['Enter play    Space pause / resume    S stop','N / P next or previous    Left / Right seek 5s',
          '+ / - volume    R repeat off / all / one','A add or remove selected track in playlist',
          still?'L switch library / playlist    Reduced motion':'L switch library / playlist    V visualizer',
          drag?'Drag the bar, then release to seek.':
            ptr?'Click a selected row to play or the bar to seek.':'Arrows select a track. Enter plays it.',
          '/ find title    Enter apply    Esc clear filter',
          'G select playing track     [ ] move in playlist',
          'Search only changes the list you see.',
          'With an empty playlist the full library plays.',
          background?'B or Back keeps playback. Q stops and exits.':'Q or Back stops playback and exits.',
          'Esc or ? closes help']
        const helpLines=w<50||h<15?[
          'Enter play  Space pause  S stop',
          'N/P track  Left/Right seek  +/- vol',
          'A queue  L list  R repeat  / search',
          'G playing  [ ] move  Esc clear',
          still?'Static display':'V visualizer',
          background?'B keep playing  Q stop and exit':'Q stop and exit',
          'Esc or ? closes help'
        ]:lines
        helpLines.forEach((s,j)=>put(1,j+2,s,15))
      }else{
        row(0,'TAF / PLAYER     '+d.status+'    Vol '+d.volume+'%   Repeat '+d.repeat)
        row(1,d.current?.title||'Select a track and press Enter',15,4)
        if(size&&d.view==='scope'){
          // Backends report unipolar levels. The shared waveform accepts signed PCM.
          draw(b,Waveform({x:1,y:2,w:w-2,h:size,bg:0,fg:11,
            samples:d.wave.map(level=>2*level-1)}))
        }else if(size){
          for(let x=0;x<w-2;x+=2){
            const value=d.bars[Math.floor(x*d.bars.length/(w-2))]??0
            for(let j=0;j<Math.round(value*size);j++)b.set(1+x,size+1-j,'█',j>size*.75?12:j>size*.5?14:10,0)
          }
        }
        const time=scrub??d.time
        const pos=d.length?Math.round((w-1)*time/d.length):0
        row(size+2,'',7,8)
        if(d.current)b.fill(0,size+2,clamp(pos,w-1)+1,1,' ',{bg:scrub==null?11:14})
        put(1,size+3,clock(time)+' / '+(d.current?.live?'LIVE':d.length?clock(d.length):'--:--')+'     '+(scrub!=null?'SEEK':still?'STILL':d.view)+'    '+(queued?'PLAYLIST':'LIBRARY')+' '+list.length,11)
        if(!list.length)put(1,size+4,query?'No title matches. Esc clears search.':queued?'Empty playlist. L library, A add.':'No supported audio files.',14)
        list.slice(top,top+height).forEach((t,j)=>{
          const sel=j+top===i,n=d.queue.indexOf(t)
          row(j+size+4,(d.current===t?'> ':'  ')+(n>=0?String(n+1):'-').padStart(3)+'  '+t.title,sel?0:15,sel?14:0)
        })
        if(editing){
          row(h-3,'Find title / '+query+'_',0,14)
          row(h-2,'Enter apply     Backspace edit     Esc cancel',15,1)
        }else{
          row(h-3,notice||(query?'Esc clear / '+query:'A queue  L list  / find  G playing  ? help'),notice?14:11,0)
          row(h-2,(queued?'[ ] move   ':'R repeat   ')+(background?'B background   ':'+/- vol   ')+'Q stop and exit',7,1)
          buttons.forEach((v,j)=>put(j*step,h-1,(still&&v==='View'?'':v).slice(0,step).padEnd(step),0,j%2?7:11))
        }
      }
      const generation=d.generation
      styleBars(ui, [0,h-1])
      if(ptr)ptr.flush(rev);else ui.flush()
      const ms=d.current?Math.max(still?1000:120,Math.ceil(1000/Math.max(1,ui.capabilities?.maxFPS ?? 10))):500
      const event=read?await read(ms):ptr?await ptr.read(ms):await ui.key(ms)
      if(!event)continue
      verify()
      const k=event.key||event
      if(k.action&&(caps?.pointer===false||ui.cols!==w||ui.rows!==h||generation!==d.generation||k.revision!=null&&k.revision!==rev)){
        scrub=undefined;continue
      }
      let c=k.ch?.toLowerCase()||k.name
      if(scrub!=null){
        // Do not spawn another decoder per motion event. Only the release
        // on the current track and current layout commits the new position.
        if(k.action==='move'){scrub=d.length*k.col/(w-1);continue}
        scrub=undefined
        if(k.action==='release'&&k.button===0){d.seek(d.length*k.col/(w-1));continue}
        if(k.action==='cancel'||c==='escape')continue
      }
      if(narrow){if(c==='q')return;continue}
      if(help){if(['escape','?','q'].includes(c)||k.action==='press')help=false;continue}
      if(editing){
        if(k.name==='escape'){({query,i}=editing);editing=null}
        else if(k.name==='enter')editing=null
        else if(k.name==='backspace'){
          query=query.slice(0,measure(query,profile).at(-1)?.start??0);i=0
        }else if(!k.ctrl&&!k.alt&&!k.meta&&!k.super&&!k.action){
          const input=k.text??k.ch
          if(typeof input==='string'&&!/[\x00-\x1f\x7f-\x9f]/u.test(input)){
            const next=query+input
            if(next.length<=128&&measure(next,profile).reduce((n,r)=>n+r.cells,0)<=w-15){
              query=next;i=0
            }
          }
        }
        continue
      }
      notice=''
      if(k.action==='wheel')c=k.deltaRows>0?'down':'up'
      else if(k.action==='press'&&k.button===0){
        if(k.row===h-1)c=['enter',' ','p','n','s','a','l','v','?','b'][Math.floor(k.col/step)]
        else if(k.row===size+2&&d.length&&!d.current?.live){
          const target=d.length*k.col/(w-1)
          if(drag)scrub=target
          else d.seek(target)
        }
        else if(k.row>=size+4&&k.row<size+4+height){
          const next=top+k.row-size-4
          if(list[next]){if(next===i)c='enter';i=next}
        }
      }
      if(c==='/'){editing={query,i};continue}
      if(c==='escape'&&query){query='';i=Math.max(0,source.indexOf(item));continue}
      if(c==='q'||c==='escape'||c==='b'){stay=!!background&&c==='b';return}
      if(c==='?')help=true
      if(c==='enter')d.play(item)
      if(c===' ')d.toggle(item)
      if(c==='s')d.stop()
      if(c==='n'||c==='p')d.skip(c==='n'?1:-1)
      if(c==='a'&&item){
        if(d.queue.length>=(d.queueLimit??128)&&!d.queue.includes(item))notice=d.queueLimit<128?
          'Playlist full. Open omitted folders to edit.':'Playlist full. Remove a track with A.'
        else{d.enqueue(item);previousSource=null}
      }
      if(c==='l'){queued=!queued;query='';i=0}
      if(c==='g'){
        if(!d.current)notice='Nothing playing.'
        else{
          queued=queued&&d.queue.includes(d.current)
          query=''
          i=(queued?d.queue:d.tracks).indexOf(d.current)
        }
      }
      if(c==='['||c===']'){
        const step=c==='['?-1:1
        if(!queued)notice='Press L to reorder the playlist.'
        else if(query)notice='Clear search with Esc before reordering.'
        else if(item&&d.move?.(item,step)){i+=step;previousSource=null;rev++}
      }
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
    if(!revoked&&!ui.signal?.aborted)await save?.(d.preferences())
  }
}
