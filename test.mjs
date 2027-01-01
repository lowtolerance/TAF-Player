import './check-host.mjs'
import './check-rbi.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import {writeFileSync,mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {Deck,player} from './player.js'
import {native,library,analyze,localPlaylist} from './native.js'
import {wav,fresh} from './tracker-song.js'
import {MemoryTransport} from './vendor/src/transport/memory.js'
import {runApp} from './vendor/src/runtime/index.js'
import {TerminalSession} from './vendor/src/session/index.js'
import {makeCaps} from './vendor/src/term/caps.js'

const tracks=['a','b','c'].map(id=>({id,title:id}))
test('queue, auto advance, stale completion, pause and volume',()=>{
  const callbacks=[]
  const d=new Deck(tracks,(t,cb)=>{
    callbacks.push(cb)
    return {stop(){},pause:p=>cb({status:p?'Paused':'Playing'}),seek:time=>cb({time}),volume(){}}
  })
  d.enqueue(tracks[2]);d.enqueue(tracks[0])
  d.play(tracks[2]);callbacks[0]({status:'Playing',length:8})
  d.toggle();assert.equal(d.status,'Paused')
  d.seek(15);assert.equal(d.time,8)
  d.setVolume(-5);assert.equal(d.volume,0)
  callbacks[0]({end:true});assert.equal(d.current.id,'a')
  callbacks[0]({error:true});assert.equal(d.current.id,'a')
  callbacks[1]({end:true});assert.equal(d.status,'Stopped')
  assert.deepEqual(new Deck(tracks,null,d.preferences()).queue,d.queue)
})
test('meters derive from PCM',()=>{
  const b=Buffer.alloc(4096)
  assert.ok(analyze(b).bars.every(x=>x===0))
  b.writeInt16LE(27000,2048)
  assert.ok(analyze(b).bars.some(x=>x>0))
})
for(const mouse of [false,true])test(mouse?'mouse playback':'keyboard playback',async()=>{
  const wire=new MemoryTransport({caps:mouse?makeCaps('modern',{mouse:'sgr'}):makeCaps('ansi'),capacity:512})
  const s=new TerminalSession(wire)
  const events=[]
  const deck=new Deck(tracks,t=>{events.push(t.id);return {stop:()=>events.push('stop')}})
  try{
    const task=runApp(s,player,{deck})
    await wait(80)
    wire.send(Buffer.from(mouse?'\x1b[<0;3;25Maq':'\x1b[B\raq'))
    await task
    assert.deepEqual(events,[mouse?'a':'b','stop'])
    assert.equal(deck.queue.length,1)
  }finally{s.close()}
})
test('native decode and dummy audio device',{skip:!process.env.TEST_AUDIO,timeout:15000},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'taf-player-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const b=wav(fresh()).subarray(0,44144)
  b.writeUInt32LE(b.length-8,4);b.writeUInt32LE(b.length-44,40)
  b.writeInt16LE(15000,2048)
  writeFileSync(join(dir,'fixture.wav'),b)
  const events=[]
  await new Promise((resolve,reject)=>{
    const handle=native(library([dir])[0],e=>{
      events.push(e)
      if(e.end)resolve()
      if(e.error)reject(Error('decode failed'))
    },50)
    t.after(()=>handle.stop())
  })
  assert.ok(events.some(e=>e.status==='Playing'&&e.time>0))
})

import {Screen} from './vendor/src/term/screen.js'
test('reduced motion preserves playback, title fallback and display preferences',async()=>{
  const screen=new Screen(80,25)
  const deck=new Deck([{id:'t',title:'界 title'}],()=>({stop(){}}))
  deck.play(deck.tracks[0])
  deck.bars=[1]
  let count=0
  await player({screen,cols:80,rows:25,flush(){},
    capabilities:{encoding:'cp437',reducedMotion:true,maxFPS:1},
    services:{deck,read(ms){
      const text=screen.ch.join('')
      assert.match(text,/STILL/)
      assert.ok(text.includes('? title'))
      assert.doesNotMatch(text,/█|View/)
      assert.equal(ms,1000)
      assert.ok(deck.current)
      return {name:'char',ch:count++?'q':'v'}
    }}})
  assert.equal(deck.view,'spectrum')
  assert.equal(deck.current,null)
})

test('scope renders signed levels as CP437 half blocks inside the plot',async()=>{
  const wire=new MemoryTransport({caps:makeCaps('ansi'),capacity:512})
  const session=new TerminalSession(wire)
  const deck=new Deck(tracks,(t,update)=>{
    update({wave:[0,.5,1]})
    return {stop(){}}
  },{view:'scope'})
  deck.play(tracks[0])
  try{
    const task=runApp(session,player,{deck})
    await new Promise(resolve=>setImmediate(resolve))
    const bytes=Buffer.concat(wire.take())
    assert.ok(bytes.includes(220)&&bytes.includes(223))
    const {ch,cols}=session.screen
    assert.ok(ch.slice(cols,cols*2).join('').includes(tracks[0].title))
    assert.deepEqual(ch.map((g,i)=>'▀▄'.includes(g)?Math.floor(i/cols):-1)
      .filter((r,i,a)=>r!==-1&&a.indexOf(r)===i).sort((a,b)=>a-b),[2,6,9])
    wire.send(Buffer.from('q'))
    await task
  }finally{session.close()}
})

async function operate(deck,commands,{inspect=()=>{},services={},caps={}}={}){
  const screen=new Screen(50,15)
  let i=0
  await player({screen,cols:50,rows:15,flush(){},capabilities:{pointer:false,encoding:'cp437',...caps},
    services:{deck,...services,read(){
      const input=commands[i++]
      assert.ok(input,'unexpected read '+i)
      inspect(screen,input,i)
      if(typeof input==='object')return input
      return input.length===1?{name:'char',ch:input}:{name:input}
    }}})
  assert.equal(i,commands.length)
}
test('title filter uses associated text, edits one grapheme and keeps commands literal',async()=>{
  const items=[{id:1,title:'Other'},{id:2,title:'Québec demo'},{id:3,title:'Queue'}]
  const played=[]
  const deck=new Deck(items,t=>{played.push(t.id);return {stop(){}}})
  await operate(deck,['/','q',{name:'text',text:'ue\u0301x\u0308'},'backspace','enter','enter','escape','a','q'],{
    inspect(screen,cmd,i){
      const text=screen.ch.join('')
      if(i===4)assert.match(text,/No title matches/)
      if(i===6){assert.match(text,/LIBRARY 1/);assert.match(text,/Québec demo/)}
    }})
  assert.deepEqual(played,[2])
  assert.deepEqual(deck.queue,[items[1]])
})

test('search cancel, playlist reorder and G preserve selection and auto advance order',async()=>{
  const played=[]
  let saved
  const deck=new Deck(tracks,t=>{played.push(t.id);return {stop(){}}},{queue:['a','b','c']})
  await operate(deck,['l','down','/','c','escape','[','enter','n','g','a','q'],{
    services:{save:p=>saved=p}})
  assert.deepEqual(played,['b','a'])
  assert.deepEqual(saved.queue,['b','c'])
  assert.deepEqual(new Deck(tracks,null,saved).queue,[tracks[1],tracks[2]])
})

test('filtered queue cannot accidentally reorder unseen items and refreshes on removal',async()=>{
  const deck=new Deck(tracks,null,{queue:['a','b','c']})
  await operate(deck,['l','/','b','enter',']','a','q'],{
    inspect(screen,cmd,i){
      if(i===6)assert.match(screen.ch.join(''),/Clear search/)
      if(i===7)assert.match(screen.ch.join(''),/No title matches/)
    }})
  assert.deepEqual(deck.preferences().queue,['a','c'])
})

test('stored settings are limited to known titles and safe levels',()=>{
  const items=Array.from({length:150},(_,id)=>({id,title:String(id)}))
  const deck=new Deck(items,null,{queue:[-1,0,0,...items.map(t=>t.id)],repeat:'bad',volume:1000,view:'strange'})
  assert.deepEqual(deck.queue,items.slice(0,128))
  assert.equal(deck.volume,100)
  assert.equal(deck.repeat,'off')
  assert.equal(deck.view,'spectrum')
  assert.deepEqual(new Deck(items,null,{queue:'bad'}).queue,[])
  assert.equal(new Deck(items,null,null).volume,60)
})

test('declined host playback releases a late handle and revoked access blocks writes',async()=>{
  let stopped=0,saved=0,revoked=false
  const deck=new Deck(tracks,(track,cb)=>{
    cb({error:true})
    return {stop(){stopped++}}
  })
  deck.play(tracks[0])
  assert.equal(deck.output,null)
  assert.equal(stopped,1)
  await assert.rejects(operate(deck,['enter'],{
    services:{save(){saved++},check(){if(revoked)throw Error('revoked')}},
    inspect(){revoked=true}}),/revoked/)
  assert.equal(stopped,1)
  assert.equal(saved,0)
})

test('legacy click seeks once, blocked pointer grants ignore custom reports',async()=>{
  const seeks=[]
  const deck=new Deck(tracks,(_,cb)=>{
    cb({status:'Playing',length:49})
    return {stop(){},seek:t=>seeks.push(t)}
  })
  const press={kind:'pointer',action:'press',button:0,row:7,col:21}
  await operate(deck,['enter',press,'q'])
  assert.deepEqual(seeks,[])
  await operate(deck,['enter',press,'q'],{caps:{pointer:true,drag:false}})
  assert.deepEqual(seeks,[21])
})

test('scrubbing previews locally, commits once and cancels on track change, resize or Esc',async()=>{
  const seeks=[],screen=new Screen(50,15)
  const deck=new Deck(tracks,(track,cb)=>{
    cb({status:'Playing',length:49})
    return {stop(){},seek:t=>seeks.push([track.id,t])}
  })
  deck.play(tracks[0])
  let n=0,revision,closed=false
  const ptr={flush(r){revision=r},close(){closed=true},read(){
    const mouse=(action,col)=>({kind:'pointer',action,col,row:7,revision,button:0})
    switch(++n){
      case 1:case 4:case 7:case 9:return mouse('press',0)
      case 2:return mouse('move',28)
      case 3:
        assert.match(screen.ch.join(''),/0:28 \/ 0:49 +SEEK/)
        assert.deepEqual(seeks,[])
        return mouse('release',30)
      case 5:return {key:{name:'escape'}}
      case 6:return mouse('release',29)
      case 8:deck.skip(1);return mouse('release',18)
      case 10:screen.resize(60,15);return mouse('release',8)
      case 11:return {key:{name:'char',ch:'q'}}
      default:assert.fail('unexpected input')
    }
  }}
  await player({screen,get cols(){return screen.cols},rows:15,capabilities:{pointer:true,drag:true},
    services:{deck},openPointer(options){assert.ok(options.drag);return ptr}})
  assert.equal(n,11)
  assert.deepEqual(seeks,[['a',30]])
  assert.ok(closed)
})

test('SGR drag travels through a TAF session and restores click reporting on exit',async()=>{
  const wire=new MemoryTransport({cols:50,rows:15,caps:makeCaps('modern',{mouse:'sgr'}),capacity:100})
  const session=new TerminalSession(wire)
  const seeks=[]
  const deck=new Deck(tracks,(_,cb)=>{
    cb({status:'Playing',length:49})
    return {stop(){},seek:t=>seeks.push(t)}
  })
  deck.play(tracks[0])
  try{
    const task=runApp(session,player,{deck})
    await new Promise(resolve=>setImmediate(resolve))
    wire.send(Buffer.from('\x1b[<0;1;8M\x1b[<32;25;8M\x1b[<0;30;8mq'))
    await task
    assert.deepEqual(seeks,[29])
    const output=Buffer.concat(wire.take()).toString('latin1')
    assert.ok(output.includes('\x1b[?1002h'))
    assert.ok(output.includes('\x1b[?1002l'))
  }finally{session.close()}
})

test('overlapping paths share a queue entry; omitted tracks survive visible reorder and removal',t=>{
  const dir=mkdtempSync(join(tmpdir(),'taf-player-list-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const [a,b,c,d]=['a','b','c','d'].map(name=>join(dir,name+'.wav'))
  for(const path of [a,b,c,d])writeFileSync(path,'')
  const full=library([dir,a,b])
  assert.deepEqual(full.map(t=>t.id),[a,b,c,d])
  const partial=library([a,c,d])
  const playlist=localPlaylist(partial,[a,b,c,d,b,'https://example.invalid/test.mp3'])
  assert.equal(playlist.limit,127)
  assert.deepEqual(playlist.queue,[a,c,d])
  assert.deepEqual(playlist.merge(playlist.queue),[a,b,c,d])
  const deck=new Deck(partial,null,{queue:playlist.queue})
  deck.enqueue(partial[2])
  deck.move(partial[1],-1)
  const reopened=new Deck(full,null,{queue:playlist.merge(deck.preferences().queue)})
  assert.deepEqual(reopened.preferences().queue,[c,b,a])
  assert.deepEqual(playlist.merge([]),[b])
})

test('a full playlist of omitted local tracks reserves its slots',async()=>{
  const saved=Array.from({length:128},(_,i)=>join(tmpdir(),i+'.wav'))
  const items=[{id:join(tmpdir(),'other.wav'),title:'Other'}]
  const playlist=localPlaylist(items,saved)
  const deck=new Deck(items,null)
  deck.queueLimit=playlist.limit
  await operate(deck,['a','q'],{inspect(screen,cmd){
    if(cmd==='q')assert.match(screen.ch.join(''),/Playlist full/)
  }})
  assert.equal(deck.queue.length,0)
  assert.deepEqual(playlist.merge(deck.preferences().queue),saved)
})
