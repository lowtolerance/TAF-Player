import './check-host.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import {writeFileSync,mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {Deck,player} from './player.js'
import {native,library,analyze} from './native.js'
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
