import {launch,options} from './local-host.js'
import {readFileSync,writeFileSync,mkdirSync,renameSync} from 'node:fs'
import {join} from 'node:path'
import {homedir} from 'node:os'
import {Deck,player} from './player.js'
import {native,library,localPlaylist} from './native.js'
const settings=options(process.argv.slice(2))

const dir=process.env.TAF_PLAYER_HOME||join(homedir(),'.taf-player')
mkdirSync(dir,{recursive:true,mode:0o700})
const path=join(dir,'playlist.json')
let prefs={}
try{prefs=JSON.parse(readFileSync(path,'utf8'))}catch(e){if(e.code!=='ENOENT')throw e}
const args=settings.args
const tracks=library(args.length?args:['.'])
const playlist=localPlaylist(tracks,prefs?.queue)
const deck=new Deck(tracks,native,{...prefs,queue:playlist.queue})
deck.queueLimit=playlist.limit
function save(state){
  const tmp=path+'.'+process.pid
  state.queue=playlist.merge(state.queue)
  writeFileSync(tmp,JSON.stringify(state),{mode:0o600})
  renameSync(tmp,path)
}
await launch(player,{deck,save},settings)
