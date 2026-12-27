import {spawn} from 'node:child_process'
import {extname,resolve,basename,isAbsolute} from 'node:path'
import {readdirSync,statSync,readFileSync} from 'node:fs'
import {wav} from './tracker-song.js'
import {supported} from './player.js'

export function library(args){
  const tracks=[]
  for(const arg of args){
    if(arg.startsWith('https://')){
      const u=new URL(arg)
      if(u.username||u.password)throw Error('Use a direct stream without credentials')
      tracks.push({id:arg,title:'Radio / '+u.host,live:true})
      continue
    }
    const p=resolve(arg)
    const files=statSync(p).isDirectory()?readdirSync(p).sort().map(n=>resolve(p,n)):[p]
    for(const path of files){
      if(supported.test(path)&&statSync(path).isFile())tracks.push({id:path,title:basename(path)})
    }
  }
  // Passing a directory alongside one of its files must not produce two
  // independent queue toggles for the same persistent track ID.
  return [...new Map(tracks.map(t=>[t.id,t])).values()]
}

// Only the local host knows saved paths. Keep omitted files out of the
// playable deck while reserving their slots for the next complete scan.
export function localPlaylist(tracks,saved){
  const available=new Set(tracks.filter(t=>!t.live).map(t=>t.id))
  const order=new Set()
  if(Array.isArray(saved))for(const id of saved){
    if(typeof id==='string'&&isAbsolute(id)&&supported.test(id))order.add(id)
    if(order.size===128)break
  }
  const queue=[...order].filter(id=>available.has(id))
  const limit=128-(order.size-queue.length)
  return {queue,limit,merge(ids){
    const current=[...new Set(ids.filter(id=>available.has(id)))].slice(0,limit)
    const out=[]
    let i=0
    for(const id of order){
      if(!available.has(id))out.push(id)
      else if(current.includes(id))out.push(current[i++])
      // An absent ID from this scan's *available* tracks was removed by A.
    }
    return out.concat(current.slice(i))
  }}
}

// Sample a 1024-frame window of decoded stereo s16le audio.
export function analyze(chunk){
  const n=Math.min(1024,chunk.length>>2),samples=[],wave=[],bars=[]
  for(let i=0;i<n;i++){
    const v=(chunk.readInt16LE(i*4)+chunk.readInt16LE(i*4+2))/65536
    if(i%24===0)wave.push(.5+v/2)
    samples.push(v*(.5-.5*Math.cos(2*Math.PI*i/n)))
  }
  for(let i=0;i<32;i++){
    const c=2*Math.cos(2*Math.PI*65*180**(i/31)/44100)
    let a=0,b=0
    for(const v of samples){const y=v+c*a-b;b=a;a=y}
    const power=Math.max(0,a*a+b*b-c*a*b)
    bars.push(Math.min(1,Math.log1p(100*Math.sqrt(power)/Math.max(1,n))/3))
  }
  return {bars,wave}
}

export function native(track,emit,volume){
  let generation=0,decoder,sink,probe,paused=false,time=0,length=0
  const ext=extname(track.id).toLowerCase()
  const format=({'.wav':'wav','.mp3':'mp3','.ogg':'ogg','.oga':'ogg','.flac':'flac','.json':'wav'})[ext]||'libopenmpt'
  let project
  if(!track.live&&ext==='.json'){
    if(statSync(track.id).size>65536)throw Error('Oversized project')
    project=wav(JSON.parse(readFileSync(track.id,'utf8')))
    length=(project.length-44)/44100
  }
  const input=track.live?['-protocol_whitelist','https,tls,tcp','-f','mp3','-i',track.id]:
    ['-protocol_whitelist',project?'pipe':'file','-f',format,'-i',project?'pipe:0':track.id]
  function stop(){
    generation++
    decoder?.kill();sink?.kill();probe?.kill()
  }
  function start(){
    stop()
    const id=generation
    const fail=()=>{if(id===generation){stop();emit({error:true})}}
    const seek=time&&!track.live?['-ss',String(time)]:[]
    const args=project?[...input,...seek]:[...seek,...input]
    decoder=spawn('ffmpeg',['-v','error','-re',...args,'-map','0:a:0','-vn','-ac','2','-ar','44100','-f','s16le','pipe:1'],{stdio:['pipe','pipe','ignore'],windowsHide:true})
    sink=spawn('ffplay',['-v','error','-nodisp','-autoexit','-f','s16le','-ar','44100','-ch_layout','stereo','-i','pipe:0'],{stdio:['pipe','ignore','ignore'],windowsHide:true})
    // Explicit stereo input works with both old and new FFplay builds.
    const output=sink.stdin,source=decoder.stdout
    decoder.on('error',fail);sink.on('error',fail)
    output.on('error',fail)
    decoder.stdin.on('error',()=>{})
    decoder.stdin.end(project)
    let last=0,played=false,tail=Buffer.alloc(0)
    source.on('data',buf=>{
      if(id!==generation)return
      const pcm=tail.length?Buffer.concat([tail,buf]):buf
      const n=pcm.length-pcm.length%4
      tail=pcm.subarray(n)
      if(!n)return
      played=true
      time+=n/176400
      for(let j=0;j<n;j+=2)pcm.writeInt16LE(Math.round(pcm.readInt16LE(j)*volume/100),j)
      if(!output.write(pcm.subarray(0,n)))source.pause()
      if(Date.now()-last>=90){
        last=Date.now()
        emit({status:'Playing',time,length,...analyze(pcm.subarray(0,n))})
      }
    })
    output.on('drain',()=>{if(id===generation)source.resume()})
    decoder.on('close',code=>{
      if(id!==generation)return
      if(code!==0||!played)fail()
      else output.end()
    })
    sink.on('close',code=>{
      if(id!==generation)return
      if(code!==0||!played)fail()
      else{stop();emit({end:true})}
    })
    if(!track.live&&!project&&!length){
      probe=spawn('ffprobe',['-v','error','-show_entries','format=duration','-of','csv=p=0',...input],{stdio:['ignore','pipe','ignore'],windowsHide:true})
      probe.on('error',()=>{})
      probe.stdout.on('data',s=>{if(id===generation&&Number.isFinite(+s))length=+s})
    }
  }
  start()
  return {stop,volume:v=>{volume=v},pause:value=>{
    paused=value
    if(value){stop();emit({status:'Paused',time})}
    else{if(track.live)time=0;emit({status:'Loading'});start()}
  },seek:t=>{time=t;emit({time});if(!paused)start()}}
}
