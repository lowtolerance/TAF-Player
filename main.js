import {TerminalSession,Disconnected} from './vendor/src/session/index.js'
import {runApp} from './vendor/src/runtime/index.js'
import {stdioTransport} from './vendor/src/transport/stdio.js'
import {readFileSync,writeFileSync,mkdirSync,renameSync} from 'node:fs'
import {join} from 'node:path'
import {homedir} from 'node:os'
import {Deck,player} from './player.js'
import {native,library} from './native.js'

const dir=process.env.TAF_PLAYER_HOME||join(homedir(),'.taf-player')
mkdirSync(dir,{recursive:true,mode:0o700})
const path=join(dir,'playlist.json')
let prefs={}
try{prefs=JSON.parse(readFileSync(path,'utf8'))}catch(e){if(e.code!=='ENOENT')throw e}
const args=process.argv.slice(2)
const deck=new Deck(library(args.length?args:['.']),native,prefs)
function save(state){
  const tmp=path+'.'+process.pid
  state.queue=state.queue.filter(id=>!id.startsWith('https:'))
  writeFileSync(tmp,JSON.stringify(state),{mode:0o600})
  renameSync(tmp,path)
}
const wire=stdioTransport()
try{await runApp(new TerminalSession(wire),player,{deck,save})}
catch(e){if(!(e instanceof Disconnected))throw e}
finally{wire.close()}
