"use strict"
const $ = id => document.getElementById(id)
const canvas = document.querySelector("canvas")
const ctx = canvas.getContext("2d")
const floaters = $("floaters").getContext("2d")
const form = $("compose")
const nameKey="dmtools.playerName"
let playerName="", ooc=false
function initials(name){
    const words=name.split(/\s+/)
    const first=Array.from(words[0])[0]
    const last=words.length>1?Array.from(words.at(-1))[0]:""
    return Array.from((first+last).toUpperCase()).slice(0,2).join("")
}
const input = form.querySelector("input")
const invite = new URLSearchParams(location.hash.slice(1))
const room = invite.get("room"), ticket = invite.get("ticket")
const hexBytes=bytes=>Array.from(bytes,x=>x.toString(16).padStart(2,"0")).join("")
const clientBytes=crypto.getRandomValues(new Uint8Array(16))
const client=hexBytes(clientBytes)
const evilSeat=-1
let evil=false, enemyKey
const seatKey="dmtools.lastSeat."+room
let receipt, table, choosing=null, claimTimer, previousSeat
try{previousSeat=sessionStorage.getItem(seatKey)}catch{}
const local = location.origin === "http://127.0.0.1:18437"
const images = new Map(), pointers = new Map()
let socket, board, playerUnit, me, live = false, pending, menu, target, pan, pinch, animation, toast, reconnect
let width, height, dpr, world, mapWidth, mapHeight, lastSeen = 0, chatCount = -1
const view = {x:0, y:0, z:1}
const R = 40 / Math.sqrt(3), step = 1.5 * R
const center = (x,y) => [R+x*step,20+40*y+20*(x%2)]
const pos = u => u.center ?? center(u.x,u.y)
let shakeX=0, shakeY=0, tremorAt=0
const screen = ([x,y]) => [view.x+shakeX+x*view.z,view.y+shakeY+y*view.z]
const point = ([x,y]) => [(x-view.x-shakeX)/view.z,(y-view.y-shakeY)/view.z]
const distance = (a,b) => Math.hypot(a[0]-b[0],a[1]-b[1])
const clamp = (v,lo,hi) => Math.max(lo,Math.min(hi,v))
const mobile = () => width < 760 || height < 460
function node(tag, text, cls) {
    const e = document.createElement(tag)
    if (text != null) e.textContent = text
    if (cls) e.className = cls
    return e
}
function avatar(e, key) {
    const image = images.get(key)
    e.hidden = !image
    if (image && e.src !== image.src) e.src = image.src
    return e
}
function notice(text) {
    $("notice").textContent = text
    $("notice").hidden = false
    clearTimeout(toast)
    toast = setTimeout(()=> $("notice").hidden = true, 3000)
}
let selectedId=null, labelStarted=0, normalUnits=[]
const enemyActor=u=>u.enemy && !u.echo && !u.playable
const controls=u=>evil?enemyActor(u):u===playerUnit || u.summoner===playerUnit.id
const speakerUnit=()=>evil?me:playerUnit
function controlledUnit(id){
    if(!playerUnit) return null
    return board.units.find(u=>u.id===id && u.hp>0 && controls(u))
}
function showActor(fresh){
    $("name").textContent=me.name
    updateHealth(me,fresh)
    $("profile").disabled=!me.sheet
    if(fresh || !me.sheet) setSheetOpen(false)
    if($("sheet").open) renderSheet(sheetTab)
    avatar($("portrait"),me.portrait)
}
function selectToken(id){
    if(selectedId!==id) labelStarted=performance.now()
    selectedId=id
    if(playerUnit && !controlledUnit(board.reaction)){
        const actor=controlledUnit(id)??playerUnit
        if(actor!==me){
            me=actor
            showActor(true)
            if(evil){
                syncHallucination(me)
                showSpeaker()
            }
        }
    }
    redraw()
}
let aimPoints=[], reactionStart=0, countdownStart=0
function closeMenu() {
    queuedStep=null
    aimPoints=[]
    if(menu) labelStarted=performance.now()
    menu = target = null
    canvas.style.cursor="grab"
    $("wheel").hidden = true
    redraw()
}
function status(connected) {
    live = connected
    document.body.classList.toggle("live",live)
    $("status").textContent = live ? "Connected" : "Waiting for DM"
    input.disabled = $("send").disabled = !live || !!pending?.chat
    $("speaker").disabled = !playerUnit || input.disabled
    if (!live) {
        stopTyping()
        $("typing").textContent=""
        closeMenu()
    }
}
function seatMessage(kind,actor){
    if(!table || socket?.readyState!==1) return
    socket.send(JSON.stringify({kind,actor,client,ticket,session:table.session,hidden:document.hidden,playerName:kind==="claim" || kind==="spectate"?playerName:undefined}))
}
function claimSeat(id){
    if(choosing!=null || table.claims[id]) return
    choosing=id
    seatMessage("claim",id)
    clearTimeout(claimTimer)
    claimTimer=setTimeout(()=>{
        if(choosing==null) return
        choosing=null
        if(table && !board) showChoices()
    },4500)
    showChoices()
}
$("spectate").onclick=()=>update(table,null)
$("evil").onclick=()=>claimSeat(evilSeat)
function showChoices(){
    const row=$("tokens")
    const available=table.units.filter(u=>u.playable)
    $("join").hidden=false
    $("join").classList.add("picking")
    $("explain").textContent=available.length?"":"Waiting for playable characters."
    row.hidden=!available.length
    $("spectate").hidden=false
    $("spectate").disabled=choosing!=null
    $("evil").hidden=table.enemySeat==null
    $("evil").disabled=!table.enemySeat || choosing!=null || !!table.claims[evilSeat]
    const old=new Map(Array.from(row.children,b=>[b.dataset.id,b]))
    for(const u of available){
        const id=String(u.id)
        let button=old.get(id)
        if(!button){
            button=node("button")
            button.dataset.id=id
            const img=node("img")
            img.alt=""
            button.append(img,node("div"),node("span"))
            button.onclick=()=>claimSeat(u.id)
            row.append(button)
        }
        old.delete(id)
        avatar(button.children[0],u.portrait)
        button.children[1].textContent=u.name
        const busy=!!table.claims[id]
        button.disabled=busy || choosing!=null
        button.lastElementChild.textContent=busy?"Taken":"Single"
    }
    for(const button of old.values()) button.remove()
}
function syncHallucination(actor){
    document.body.classList.toggle("hallucinating",!!actor?.hallucinating)
}
function battlefieldPortrait(id,portrait){
    return speakerUnit()?.hallucinationTokens?.[id]??portrait
}
function leaveBoard(){
    syncHallucination(null)
    setSheetOpen(false)
    evil=false
    playerUnit=me=board=pending=choosing=null
    strainBorder=null
    input.value=""
    $("profile").disabled=true
    $("join").hidden=false
    status(false)
}
async function readEnemyData(next){
    enemyKey??=crypto.subtle.importKey("raw",clientBytes,"AES-GCM",false,["decrypt"])
    const data=Uint8Array.from(atob(next.enemyData),c=>c.charCodeAt(0))
    const params={name:"AES-GCM",iv:data.slice(0,12),additionalData:new TextEncoder().encode(next.session)}
    const compressed=await crypto.subtle.decrypt(params,await enemyKey,data.slice(12))
    const stream=new Blob([compressed]).stream().pipeThrough(new DecompressionStream("deflate"))
    const {stats,hits}=await new Response(stream).json()
    for(const unit of next.units){
        if(stats[unit.id]) Object.assign(unit,stats[unit.id],{hiddenHp:false})
    }
    for(const hit of hits){
        const current=next.hits.find(h=>h.id===hit.id && h.started===hit.started)
        if(current) Object.assign(current,hit)
    }
}
function receiveTable(next){
    table=next
    const ownsEnemies=next.claims?.[evilSeat]===receipt
    const actor=ownsEnemies ? next.units.find(u=>enemyActor(u) && u.id===next.turn && u.hp>0)
        ?? next.units.find(u=>enemyActor(u) && u.hp>0) ?? next.units.find(enemyActor)
        : next.units.find(u=>u.playable && next.claims?.[u.id]===receipt)
    if(actor){
        if(!playerUnit && choosing!==(ownsEnemies?evilSeat:actor.id)){
            seatMessage("release")
            return
        }
        if(!playerUnit){
            previousSeat=receipt
            try{sessionStorage.setItem(seatKey,receipt)}catch{}
        }
        choosing=null
        evil=ownsEnemies
        if(evil && board?.turn!==next.turn && actor.id===next.turn) selectedId=null
        update(next,actor)
        return
    }
    if(playerUnit) leaveBoard()
    if(!next.claims){
        $("explain").textContent="Waiting for the DM to update the host."
        return
    }
    if(next.claims[choosing]) choosing=null
    const playable=next.units.filter(u=>u.playable)
    const full=playable.length>0 && playable.every(u=>next.claims[u.id])
    const returning=previousSeat && Object.values(next.claims).includes(previousSeat)
    if((full && !returning && !next.enemySeat) || board?.session===next.session){
        choosing=null
        update(next,null)
        return
    }
    board=null
    showChoices()
}
function waiting(){
    status(false)
    $("online").hidden=true
    if(!board){
        choosing=null
        $("tokens").hidden=true
        $("spectate").hidden=true
        $("evil").hidden=true
        $("explain").textContent="Waiting for the DM to open the table."
    }
}
function checkIn(){
    if(board && live) seatMessage(playerUnit?"keep":"spectate")
}
setInterval(checkIn,4000)
document.addEventListener("visibilitychange",checkIn)
window.addEventListener("pagehide",()=>{
    clearTimeout(reconnect)
    seatMessage("release")
    if(socket){
        socket.onclose=null
        socket.close()
    }
})
window.addEventListener("pageshow",event=>{
    if(event.persisted) location.reload()
})
function connect() {
    const url = local ? "ws://127.0.0.1:18437/play" : "wss://vtt-relay.slopverse.workers.dev/ws/"+room+"?role=player"
    socket = new WebSocket(url)
    const connection=socket
    let incoming=Promise.resolve()
    let first = !local
    const chunks = new Map()
    let emojiParts=[]
    socket.onmessage = ({data}) => {
        if(data==="pong") return
        const msg = JSON.parse(data)
        if(msg.type==="tex" && msg.emoji!==undefined) {
            const index=Number(msg.key.slice(6))
            if(index===0) emojiParts=[]
            if(index!==emojiParts.length) return
            emojiParts.push(msg.emoji)
            if(!msg.more){
                applyEmoji(...JSON.parse(emojiParts.join("")))
                emojiParts=[]
            }
        } else if(msg.type==="tex") {
            const url=(chunks.get(msg.key)??"")+msg.url
            if(msg.more){
                chunks.set(msg.key,url)
                return
            }
            chunks.delete(msg.key)
            if(!url.startsWith("data:image/png;base64,")) return
            const img = new Image()
            img.onload = ()=>{
                for(const spec of Object.values(board?.sporeEffects??{})){
                    if(msg.key===spec.image) tintedSheet(img,spec)
                }
                if(board?.scenery?.some(([key])=>key===msg.key)) treeLayer=null
                if(board?.palette?.image===msg.key || Object.values(board?.patches??{}).some(p=>p.image===msg.key)) groundLayer=null
                redraw()
            }
            img.src = url
            images.set(msg.key,img)
        } else if(msg.type==="board") {
            if(first) {first=false; return}
            lastSeen = Date.now()
            incoming=incoming.then(async()=>{
                if(msg.claims?.[evilSeat]===receipt) await readEnemyData(msg)
                if(socket===connection && connection.readyState===1) receiveTable(msg)
            }).catch(error=>{
                console.error(error)
                if(socket===connection) connection.close()
            })
        } else if(msg.type==="offline") {
            first=false
            incoming=incoming.then(()=>{if(socket===connection) waiting()})
        }
    }
    socket.onclose = () => {
        if(board) leaveBoard()
        waiting()
        clearTimeout(reconnect)
        reconnect=setTimeout(connect,2500)
    }
}
function movementAction(kind){
    return kind==="move" || kind==="hold" || kind==="dive" || kind==="jump_spike" || kind==="scoot"
}
function movementBusy(){
    return board.movementLocked??board.busy
}
function movingActor(){
    return board.playerMoves?.some(m=>m.id===me?.id)
}
function send(kind, args={}) {
    if (!live || (!playerUnit && kind!=="ooc") || pending || socket.readyState!==1) return
    const nonce = hexBytes(crypto.getRandomValues(new Uint8Array(16)))
    const chat=kind==="chat" || kind==="ooc"
    if(!chat && movementAction(kind)){
        if(movementBusy()) return
        if(movingActor()){
            if(kind==="move") queuedStep={id:me.id,x:me.x,y:me.y,args}
            return
        }
    }else if(!chat && board.volleyball && ["serve_normal","serve_float","serve_jump","serve_sky"].includes(kind)){
        if(movementBusy() || movingActor()) return
    }else if(!chat && board.busy && !(board.reaction===me.id && ["power","block","dump","spike","overpass","set","quickset","return_target"].includes(kind))) return
    const text = JSON.stringify({kind,...args,actor:chat?speakerUnit()?.id:me.id,playerName:playerUnit?undefined:playerName,ticket,client,nonce,session:board.session,revision:board.revision})
    if(new TextEncoder().encode(text).length > 2000) return notice("Message too long for this table.")
    pending = {nonce,chat,actor:me?.id,at:Date.now(),serveAim:args.key==="aim",kind:args.key==="dash"?"dash":kind}
    socket.send(text)
    if(chat) stopTyping()
    else if(kind!=="move") closeMenu()
    status(true)
}
setInterval(()=>{
    if(lastSeen && Date.now()-lastSeen>7000 && (live || !$("tokens").hidden)) waiting()
    if(pending && Date.now()-pending.at>9500){
        pending=null
        status(live)
        notice("No confirmation. Check the table before retrying.")
    }
},1000)
function emojiImage(name,item){
    const image=node("img",null,"serverEmoji")
    image.alt=":"+name+":"
    image.src="data:image/png;base64,"+item.png
    return image
}
const chatMarks={"*":"em","_":"em","**":"strong","***":"strong","__":"u","~~":"s"}
function appendChatText(element,text,numbers=false){
    const stack=[]
    let start=0
    for(const match of text.matchAll(/```[\s\S]+?```|`[^`\n]+`|\\[*_`~\\]|:[a-zA-Z0-9_+~-]+:|\*{1,3}|~~|__|(?<!\w)_|_(?!\w)/g)){
        const token=match[0]
        if(token.startsWith(":")) continue
        if(start<match.index) appendChatIcons(element,text.slice(start,match.index),numbers)
        start=match.index+token.length
        if(token.startsWith("`")){
            const width=token.startsWith("```")?3:1
            element.append(node("code",text.slice(match.index+width,start-width)))
        }else if(token.startsWith("\\")){
            element.append(token[1])
        }else if(stack.at(-1)?.token===token && !/\s/.test(text[match.index-1])){
            const {marker}=stack.pop()
            const styled=node(chatMarks[token])
            const content=token==="***"?node("em"):styled
            while(marker.nextSibling) content.append(marker.nextSibling)
            if(content!==styled) styled.append(content)
            marker.replaceWith(styled)
        }else{
            const marker=document.createTextNode(token)
            element.append(marker)
            if(start<text.length && !/\s/.test(text[start])) stack.push({token,marker})
        }
    }
    appendChatIcons(element,text.slice(start),numbers)
}
const resourceColors={hp:"#3ea852",sp:"#3489f5",strain:"#eb3737",ki:"#ffd724"}
function appendResourceText(element,text,numbers=false){
    function append(parent,part){
        if(!part) return
        if(!numbers) return parent.append(part)
        part.split(/([+-]?[0-9]+(?:[.,][0-9]+)*)/).forEach((piece,i)=>{
            if(piece) parent.append(i%2 ? node("strong",piece) : piece)
        })
    }
    let start=0
    for(const match of text.matchAll(/(?<!\w)[+-]?\d+(?:\s*\/\s*\d+)?\s+(SP(?:\/use)?|Eye Strain|Ki Points?|Ki Energy)\b|(?<=\b[Rr]egains )\d+(?:d\d+)?(?:\s*[+-]\s*\d+(?:d\d+)?)*\s+hit points?\b/g)){
        append(element,text.slice(start,match.index))
        const span=node("span")
        span.style.color=!match[1]?resourceColors.hp:match[1].startsWith("Ki")?resourceColors.ki:match[1]==="Eye Strain"?resourceColors.strain:resourceColors.sp
        append(span,match[0])
        element.append(span)
        start=match.index+match[0].length
    }
    append(element,text.slice(start))
}
function appendChatIcons(element,text,numbers){
    let start=0
    for(const match of text.matchAll(/:([a-zA-Z0-9_+~-]+):/g)){
        const name=match[1].toLowerCase(), item=serverEmoji[name]
        if(!item) continue
        appendResourceText(element,text.slice(start,match.index),numbers)
        element.append(emojiImage(name,item))
        start=match.index+match[0].length
    }
    appendResourceText(element,text.slice(start),numbers)
}
const rollStarts=new Map()
function chatDie(total,id,first){
    const {value,values=[value],modifier,dc,header}=board.rolls[id]
    const box=node("span",null,"chatRoll")
    if(header || dc!=null) box.append(node("span",header??"DC "+dc,"rollDC"))
    const pair=values.length===2
    const stage=node("span",null,pair?"rollStage pair":"rollStage")
    box.append(stage)
    const now=performance.now()
    if(id>=first) rollStarts.set(id,now)
    const age=now-(rollStarts.get(id)??-Infinity)
    const bonusStart=pair?2900:2200
    const active=age<bonusStart+(modifier?1000:0)
    if(active){
        stage.style.setProperty("--elapsed",-age+"ms")
        stage.style.setProperty("--bonus",bonusStart+"ms")
        stage.style.setProperty("--final",(bonusStart+(modifier?200:0))+"ms")
    }else rollStarts.delete(id)
    const kept=values.indexOf(value)
    values.forEach((natural,index)=>{
        const winner=index===kept
        if(!winner && age>=bonusStart) return
        const die=node("span",null,"chatDie")
        stage.append(die)
        if(active){
            die.classList.add("rolling")
            if(pair){
                die.style.setProperty("--slot",index?"42px":"-42px")
                die.classList.add(winner?"kept":"discarded")
            }
            if(pair || modifier) die.append(node("span",natural,"rollNatural"))
            else die.classList.add("simple")
            if(winner && modifier) die.append(node("span",modifier>0?"+"+modifier:modifier,
                "rollBonus "+(modifier>0?"rollGreen":"rollRed")))
        }
        if(winner){
            const result=node("span",total,"rollTotal")
            if(dc!=null) result.classList.add(Number(total)>=dc?"rollGreen":"rollRed")
            if(total.length>2) result.style.fontSize=Math.max(1,Math.floor(68/total.length))+"px"
            die.append(result)
        }
    })
    return box
}
function chatHistory() {
    if(chatCount===board.count) return
    const incoming=chatCount>=0 && board.count>chatCount && board.chat.length>0
    const first=incoming?chatCount:board.count
    if(chatCount<0) rollStarts.clear()
    for(const id of rollStarts.keys()) if(!board.rolls?.[id]) rollStarts.delete(id)
    chatCount=board.count
    const log=$("messages")
    if(incoming) toggleChat(true,true)
    log.replaceChildren()
    let id=board.count-board.chat.length
    for(const [author,key,text] of board.chat) {
        const message=node("p")
        const plain=text.replace(/\*\*([0-9]+)\*\*(?= damage! It was a CRITICAL HIT!(?: \([A-Za-z /]+\))?$)/,"$1")
        if(board.rolls?.[id]) message.append(chatDie(text,id,first))
        else appendChatText(message,plain,true)
        id++
        if(!author){
            message.className="narration"
            log.append(message)
        }else{
            const line=node("div",null,"line"), body=node("div")
            const isPlayer=key==null
            line.classList.toggle("ooc",isPlayer)
            body.append(node("small",isPlayer?author+" · OOC":author),message)
            line.append(isPlayer?node("span",initials(author),"initials"):avatar(node("img"),key),body)
            log.append(line)
        }
    }
    log.scrollTop=log.scrollHeight
}
const overlayDuration=500, overlayOvershoot=1.2
let aimStarted=0
function easeOutBack(progress,overshoot){
    if(progress<=0) return 0
    if(progress>=1) return 1
    const t=progress-1
    return 1+(1+overshoot)*t**3+overshoot*t**2
}
const grappleAnimations=new Map()
function syncGrapples(next,previous,fresh){
    if(fresh) grappleAnimations.clear()
    const now=performance.now()
    const events=next.grapples??[]
    for(const [id,g] of grappleAnimations){
        if(!events.some(event=>event.id===id)){
            if(g.kind!=="release") grappleAnimations.delete(id)
        }else if(previous?.reaction!=null && next.reaction==null) g.at+=now-reactionStart
    }
    for(const event of events){
        if(grappleAnimations.get(event.id)?.started===event.started) continue
        const at=(next.reaction!=null?reactionStart:now)-event.elapsed*1000
        grappleAnimations.set(event.id,{...event,at})
    }
}
function grappleOffset(u,time){
    const g=grappleAnimations.get(u.id)
    if(!g) return [0,0]
    let p=clamp((time-g.at)/(1000*g.duration),0,1)
    if(p>=1){
        if(g.kind==="release" && !g.goal[0] && !g.goal[1]) grappleAnimations.delete(u.id)
        return g.goal
    }
    redraw()
    if(g.kind==="tug") return g.origin.map(d=>d*(1-p)**2)
    if(g.kind==="resist") return g.origin.map((d,i)=>g.goal[i]+d*Math.sin(Math.PI*p)**2)
    if(g.kind==="drag") p=p*p*(3-2*p)
    const reach=g.kind==="pull"?1-(1-p)**3:easeOutBack(p,g.overshoot)
    return g.origin.map((v,i)=>v+(g.goal[i]-v)*reach)
}
let sporeClouds=[]
const conditionStarts=new Map()
function syncSpores(next,previous,fresh){
    const now=performance.now()
    const clock=next.reaction!=null?reactionStart:now
    const affected=next.conditionVisuals??[]
    for(const [key,old] of conditionStarts){
        if(!affected.some(event=>event.id===old.id && event.kind===old.kind)) conditionStarts.delete(key)
    }
    for(const event of affected){
        const key=event.kind+":"+event.id
        const old=conditionStarts.get(key)
        if(fresh || old?.started!==event.started){
            conditionStarts.set(key,{...event,at:clock-(fresh?event.elapsed*1000:0)})
        }else if(previous?.reaction!=null && next.reaction==null){
            old.at+=now-reactionStart
        }
    }
    if(fresh) sporeClouds=[]
    if(previous?.reaction!=null && next.reaction==null){
        for(const cloud of sporeClouds) cloud.at+=now-reactionStart
    }
    for(const event of next.spores??[]){
        if(!fresh && previous.spores?.some(old=>old.id===event.id && old.started===event.started)) continue
        const at=next.reaction!=null?reactionStart:now
        const sources=visionSources()
        if(sources.length && sources.every(u=>event.blocked?.includes(u.id))) continue
        sporeClouds.push({...event,at:at-(fresh?event.elapsed*1000:0)})
    }
}
const burstStarts=new Map()
const burstGrow=400, burstOvershoot=1.7, burstShake=2, burstHz=13, burstFade=200, burstScale=4
function syncBursts(next,previous,fresh){
    if(fresh) burstStarts.clear()
    const now=performance.now()
    if(!fresh && previous.reaction!=null && next.reaction==null){
        for(const [id,start] of burstStarts) burstStarts.set(id,start+now-reactionStart)
    }
    for(const u of next.units){
        if(!u.burstRadius && !u.exploded){
            burstStarts.delete(u.id)
            continue
        }
        const old=previous?.units.find(v=>v.id===u.id)
        if(fresh){
            if(u.burstRadius) burstStarts.set(u.id,now-burstGrow)
        }else if(u.exploded!==old?.exploded || u.burstRadius!==old?.burstRadius){
            burstStarts.set(u.id,next.reaction!=null?reactionStart:now)
        }
    }
}
let aimPointer=null, bloomAim=null
const areaRadii={bloom:100,decay:100,sleep:60}
const bloomRingWidth=3, bloomPopTime=280, bloomHideTime=120, bloomPopOvershoot=2
function drawFissure(p,direction,length,scale){
    const spec=board.sporeEffects.fissure
    const half=spec.size*length*scale/(2*spec.length)
    ctx.save()
    ctx.clip(world)
    ctx.translate(...p)
    ctx.rotate(Math.atan2(direction[1],direction[0]))
    ctx.beginPath()
    ctx.rect(0,-half,length*scale,2*half)
    ctx.fillStyle="#e8303041"
    ctx.fill()
    ctx.strokeStyle="#ff4343dc"
    ctx.lineWidth=2
    ctx.stroke()
    ctx.restore()
}
function drawBurstRange(u,p,time){
    const elapsed=Math.max(0,time-burstStarts.get(u.id))
    const scale=easeOutBack(elapsed/burstGrow,burstOvershoot)
    if(u.fissureDirection) drawFissure(p,u.fissureDirection,u.burstRadius,scale)
    else{
        ctx.save()
        ctx.clip(world)
        circle(p,u.burstRadius*scale)
        ctx.fillStyle="#e8303041"
        ctx.fill()
        ctx.strokeStyle="#ff4343dc"
        ctx.lineWidth=2
        ctx.stroke()
        ctx.restore()
    }
    redraw()
    return burstShake*Math.sin(2*Math.PI*burstHz*elapsed/1000)
}
const formAnimations=new Map()
const soldierPopTime=360
const formTime=700, formShrink=200, formHidden=40, formOvershoot=2.2, spinTime=.4, spinWindupAngle=45
function formPose(u,time){
    const end=(u.diameter??40)/2
    const form=formAnimations.get(u.id)
    if(!form) return [u.portrait,end]
    const elapsed=Math.max(0,(form.paused??time)-form.start)
    const duration=form.duration??formTime
    if(elapsed>=duration){formAnimations.delete(u.id);return [u.portrait,end]}
    if(form.paused==null) redraw()
    if(form.swap){
        if(elapsed<formShrink) return [form.portrait,form.radius*(1-(elapsed/formShrink)**2)]
        const pop=formShrink+formHidden
        return [u.portrait,end*easeOutBack((elapsed-pop)/(formTime-pop),formOvershoot)]
    }
    return [u.portrait,form.radius+(end-form.radius)*easeOutBack(elapsed/duration,formOvershoot)]
}
const proneAnimations=new Map()
const proneHeight=0.5, proneDuration=400, proneOvershoot=2
function proneScale(u,time){
    if(board.volleyProne){
        const {proneHeight,proneTime,proneOvershoot}=board.servePreview
        const end=u.prone?proneHeight:1
        const pose=board.volleyProne.find(p=>p.id===u.id)
        if(!pose) return end
        const progress=(volleyTime(time)-pose.started)/proneTime
        if(progress<1 && board.reaction==null) redraw()
        return pose.origin+(end-pose.origin)*easeOutBack(progress,proneOvershoot)
    }
    const a=proneAnimations.get(u.id)
    const end=u.prone?proneHeight:1
    if(!a) return end
    const progress=(time-a.start)/proneDuration
    if(progress>=1){
        proneAnimations.delete(u.id)
        return end
    }
    redraw()
    const eased=easeOutBack(progress,proneOvershoot)
    return a.from+(end-a.from)*eased
}
const panel=$("sheet"), sheetPane=$("sheetPane")
const chatPanel=$("chat"), chatHome=chatPanel.parentElement
let sheetTab, sheetContent
function inventorySlot(cell,slot,body){
    cell.dataset.slot=slot.slot
    if(!slot.item) return
    cell.classList.add("movable")
    let moved=false
    if(slot.enabled) cell.onclick=e=>{
        if(!moved || !e.detail) send("weapon",{key:slot.key})
    }
    cell.onpointerdown=e=>{
        if(!e.isPrimary || e.button!==0) return
        moved=false
        const rect=cell.getBoundingClientRect()
        const revision=board.revision
        let ghost,over,frame,x=e.clientX,y=e.clientY
        cell.setPointerCapture(e.pointerId)
        function hit(){
            over?.classList.remove("dropTarget")
            over=document.elementFromPoint(x,y)?.closest("[data-slot]")
            if(over!==cell) over?.classList.add("dropTarget")
        }
        function scroll(){
            if(!cell.isConnected) return stop()
            const bounds=body.getBoundingClientRect()
            const dy=y<bounds.top+32?-8:y>bounds.bottom-32?8:0
            if(dy){
                body.scrollTop+=dy
                hit()
            }
            frame=requestAnimationFrame(scroll)
        }
        function stop(){
            cancelAnimationFrame(frame)
            ghost?.remove()
            over?.classList.remove("dropTarget")
            cell.classList.remove("dragSource")
            cell.onpointermove=cell.onpointerup=cell.onlostpointercapture=cell.onpointercancel=null
        }
        cell.onpointermove=event=>{
            if(event.pointerId!==e.pointerId) return
            x=event.clientX
            y=event.clientY
            if(!moved){
                if(Math.hypot(x-e.clientX,y-e.clientY)<6) return
                moved=true
                ghost=cell.cloneNode(true)
                ghost.classList.add("dragItem")
                Object.assign(ghost.style,{left:rect.left+"px",top:rect.top+"px",width:rect.width+"px",height:rect.height+"px"})
                $("sheet").append(ghost)
                cell.classList.add("dragSource")
                frame=requestAnimationFrame(scroll)
            }
            ghost.style.transform="translate("+(x-e.clientX)+"px,"+(y-e.clientY)+"px)"
            hit()
        }
        cell.onpointercancel=cell.onlostpointercapture=stop
        cell.onpointerup=event=>{
            if(event.pointerId!==e.pointerId) return
            x=event.clientX
            y=event.clientY
            if(moved) hit()
            stop()
            if(over && over!==cell && cell.isConnected && board.revision===revision)
                send("inventory",{key:slot.item,x:slot.slot,y:Number(over.dataset.slot)})
        }
    }
}
function renderSheet(tab){
    const pages=me.sheet
    if(!Object.hasOwn(pages,tab)) tab="Sheet"
    const names=Object.keys(pages)
    const content=JSON.stringify([names,pages[tab]])
    if(tab===sheetTab && content===sheetContent) return
    const body=$("pages")
    const y=tab===sheetTab ? body.scrollTop : 0
    sheetTab=tab
    sheetContent=content
    $("tabs").replaceChildren(...names.map(name=>{
        const button=node("button",name)
        button.setAttribute("aria-pressed",String(name===tab))
        button.onclick=()=>renderSheet(name)
        return button
    }))
    body.replaceChildren()
    for(const [title,columns,cells] of pages[tab]){
        if(title) body.append(node("h2",title))
        const grid=node("div",null,"sheetGrid")
        grid.style.setProperty("--cols",columns)
        if(title==="Skills") grid.classList.add("skills")
        if(columns===1 && tab!=="Sheet") grid.classList.add("entries")
        for(const [name,value,detail] of cells){
            const slot=tab==="Inventory" && detail
            const cell=node(slot?.enabled?"button":"div",null,"sheetCell")
            const label=node("span")
            appendResourceText(label,name)
            cell.append(label)
            if(slot) inventorySlot(cell,slot,body)
            else if(detail) cell.append(node("small",detail))
            if(value){
                const line=node("div")
                for(const [i,part] of value.split(/\{\/?i\}/).entries()){
                    const piece=node(i%2?"i":"span")
                    let start=0
                    for(const match of part.matchAll(/\{color=(#[0-9a-f]{6})\}([^{}]*)\{\/color\}/gi)){
                        const type=node("span",match[2])
                        type.style.color=match[1]
                        appendResourceText(piece,part.slice(start,match.index))
                        piece.append(type)
                        start=match.index+match[0].length
                    }
                    appendResourceText(piece,part.slice(start))
                    if(name==="Swap Incense" && i%2) piece.style.color="white"
                    line.append(piece)
                }
                cell.append(line)
            }
            grid.append(cell)
        }
        body.append(grid)
    }
    body.scrollTop=y
}
function setSheetOpen(open){
    if(panel.open===open) return
    const log=$("messages")
    const top=log.scrollTop
    const atBottom=log.scrollHeight-log.clientHeight-top<=1
    const offset=line=>line.offsetTop-log.firstElementChild.offsetTop
    const anchor=atBottom?null:Array.from(log.children).find(line=>offset(line)+line.offsetHeight>top)
    const inset=anchor?top-offset(anchor):0
    if(open){
        panel.append(chatPanel)
        panel.showModal()
    }else{
        panel.close()
        chatHome.append(chatPanel)
    }
    log.scrollTop=anchor?offset(anchor)+inset:log.scrollHeight
}
$("profile").onclick=()=>{
    if(!me?.sheet || panel.open) return
    closeMenu()
    sheetTab=null
    renderSheet("Sheet")
    setSheetOpen(true)
    sheetPane.animate([{transform:"translateX(100%)"},{transform:"translateX(0)"}],{duration:450,easing:"cubic-bezier(.22,1.35,.42,1)"})
}
function dismissSheet(){
    if(!panel.open || sheetPane.getAnimations().some(a=>a.id==="closing")) return
    const motion=sheetPane.animate([{transform:getComputedStyle(sheetPane).transform},{transform:"translateX(100%)"}],{id:"closing",duration:450,easing:"cubic-bezier(.58,0,.78,-.35)"})
    motion.onfinish=()=>setSheetOpen(false)
}
$("dismiss").onclick=dismissSheet
panel.oncancel=e=>{e.preventDefault();dismissSheet()}
panel.onclick=e=>{if(e.target===panel) dismissSheet()}
const healthDuration=1000, healthOvershoot=1.7
let health, spellHealth, strainHealth
function updateBar(state,id,value,max,fresh,label,fill,stamina=false){
    const reset=fresh || !state || state.id!==id || state.stamina!==stamina
    if(!reset && state.target===value && state.max===max) return state
    if(state) cancelAnimationFrame(state.frame)
    const from=reset?value:state.value
    const start=performance.now()
    state={id,target:value,max,stamina}
    function paint(now){
        const progress=(now-start)/healthDuration
        state.value=clamp(from+(value-from)*easeOutBack(progress,healthOvershoot),0,max)
        const shown=Math.round(state.value), ratio=shown/Math.max(1,max)
        if(selectedId===id && !menu) redraw()
        label.textContent=shown+" / "+max
        fill.style.width=100*state.value/Math.max(1,max)+"%"
        if(fill.id==="fill") fill.style.background=stamina?resourceColors.ki:ratio>=1?resourceColors.hp:ratio<.15?"#d03a3a":ratio<.5?"#d6b824":"#e08226"
        if(from!==value && progress<1) state.frame=requestAnimationFrame(paint)
    }
    paint(start)
    return state
}
function updateHealth(unit,fresh){
    const {id,hp,max}=unit
    const points=unit.kiEnergy || unit.spellPoints
    $("health").hidden=false
    $("health").setAttribute("aria-label",unit.stamina?"Stamina":"Hit points")
    const [amount,maximum]=unit.stamina??[hp,max]
    health=updateBar(health,id,amount,maximum,fresh,$("hp"),$("fill"),!!unit.stamina)
    $("profile").classList.toggle("hasPoints",!!points)
    $("spellPoints").hidden=!points
    if(points){
        $("spellPoints").setAttribute("aria-label",unit.kiEnergy?"Ki Energy":"Spell points")
        $("spellFill").style.background=unit.kiEnergy?resourceColors.ki:""
        spellHealth=updateBar(spellHealth,id,points.value,points.max,fresh,$("spellValue"),$("spellFill"))
    }else if(spellHealth){
        cancelAnimationFrame(spellHealth.frame)
        spellHealth=null
    }
    const strain=unit.eyeStrain
    $("profile").classList.toggle("hasStrain",!!strain)
    $("eyeStrain").hidden=!strain
    if(strain){
        strainHealth=updateBar(strainHealth,id,strain.value,strain.max,fresh,$("strainValue"),$("strainFill"))
    }else if(strainHealth){
        cancelAnimationFrame(strainHealth.frame)
        strainHealth=null
    }
}
const soundMasks=new WeakMap()
let movementSounds=[], blindSounds=[]
function soundAge(sound,time){
    return sound.elapsed+(board.reaction==null?Math.max(0,time-sound.at)/1000:0)
}
const gazeMasks=new WeakMap()
let gazeHighlight=null
function updateGazeHighlight(time,aiming){
    if(gazeHighlight && gazeHighlight.actor!==me?.id) gazeHighlight=null
    if(aiming && !gazeHighlight?.aiming)
        gazeHighlight={actor:me.id,aiming:true,start:time,opacity:0}
    const state=gazeHighlight
    if(!state) return
    if(aiming && (!state.targets || state.ids!==me.gazeTargets)){
        state.ids=me.gazeTargets
        state.targets=new Set(state.ids)
    }
    if(!aiming && state.aiming){
        state.aiming=false
        state.start=time
        state.initial=state.opacity
    }
    const fraction=Math.min(1,(time-state.start)/180)
    const eased=fraction*fraction*(3-2*fraction)
    state.opacity=aiming ? .78*eased : state.initial*(1-eased)
    if(fraction<1) redraw()
    else if(!aiming) gazeHighlight=null
}
function drawGazeHighlight(){
    if(!gazeHighlight?.opacity) return
    const {opacity,targets}=gazeHighlight
    ctx.save()
    ctx.setTransform(dpr,0,0,dpr,0,0)
    ctx.globalAlpha=opacity*160/255
    ctx.fillStyle="black"
    ctx.fillRect(0,0,width,height)
    for(const id of targets){
        const pose=visiblePoses.get(id)
        if(!pose || hiddenTokens.has(id)) continue
        const [x,y]=screen(pose.p)
        const r=pose.radius*view.z
        if(!r || x<-r || y<-r || x>width+r || y>height+r) continue
        const image=images.get(pose.portrait)
        if(!image?.naturalWidth) continue
        ctx.globalAlpha=opacity*pose.alpha
        const h=r*pose.squish
        ctx.drawImage(silhouetteMask(image,gazeMasks,"#ff1515"),x-r,y-h,2*r,2*h)
    }
    ctx.restore()
}
function silhouetteMask(image,masks=soundMasks,color="white"){
    let mask=masks.get(image)
    if(!mask){
        mask=document.createElement("canvas")
        mask.width=image.naturalWidth
        mask.height=image.naturalHeight
        const tint=mask.getContext("2d")
        tint.drawImage(image,0,0)
        tint.globalCompositeOperation="source-in"
        tint.fillStyle=color
        tint.fillRect(0,0,mask.width,mask.height)
        masks.set(image,mask)
    }
    return mask
}
function drawMovementSounds(time,sounds=movementSounds){
    for(const sound of sounds){
        const age=soundAge(sound,time)
        if(age>=sound.duration) continue
        if(board.reaction==null) redraw()
        const image=images.get(battlefieldPortrait(sound.id,sound.portrait))
        if(!image?.naturalWidth) continue
        const mask=silhouetteMask(image)
        const [x,y]=sound.point, d=sound.diameter
        ctx.save()
        ctx.globalAlpha=sound.alpha*clamp(Math.min(age,sound.duration-age)/sound.fade,0,1)
        ctx.drawImage(mask,x-d/2,y-d/2,d,d)
        ctx.restore()
    }
}
const mushroomHideTime=300, visiblePoses=new Map(), concealing=new Map()
let hiddenTokens=new Set()
function visionSources(){
    if(evil) return board.units.filter(u=>u.enemy && u.hp>0 && u.vision)
    if(playerUnit) return board.units.filter(u=>u.vision?.owner===playerUnit.id && (u.hp>0 || u===playerUnit))
    const players=new Set(board.units.filter(u=>u.playable).map(u=>u.id))
    return board.units.filter(u=>u.vision && players.has(u.vision.owner) && (u.hp>0 || u.playable))
}
function updateSight(){
    const sources=visionSources()
    hiddenTokens=new Set(sources[0]?.vision.hidden)
    for(const {vision} of sources){
        for(const id of hiddenTokens) if(!vision.hidden.includes(id)) hiddenTokens.delete(id)
    }
    const at=performance.now()
    for(const id of concealing.keys()){
        if(!hiddenTokens.has(id) || !sources.some(u=>u.vision.mushrooms?.includes(id))) concealing.delete(id)
    }
    for(const id of hiddenTokens){
        const pose=visiblePoses.get(id)
        if(pose && sources.some(u=>u.vision.mushrooms?.includes(id))) concealing.set(id,{...pose,at})
        visiblePoses.delete(id)
    }
    movementSounds=[]
    blindSounds=[]
    for(const sound of board.sounds??[]){
        const source=board.units.find(u=>u.id===sound.id)
        if(!source?.hp) continue
        if(playerUnit?.sightRadius!=null && sound.listeners.includes(playerUnit.id) &&
           (!playerUnit.sightRadius || distance(sound.point,pos(playerUnit))>playerUnit.sightRadius)){
            blindSounds.push({...sound,at})
        }else if(hiddenTokens.has(sound.id) && sound.id!==board.attack?.id && !whipCaster(source) &&
                 sources.some(u=>sound.listeners.includes(u.id))){
            movementSounds.push({...sound,at})
        }
    }
    for(const f of resultFloaters.values()){
        f.hidden=sources.length>0 && sources.every(u=>f.blocked?.includes(u.id))
    }
}
function update(next,actor) {
    const fresh = !board || next.session!==board.session || (!evil && actor?.id!==playerUnit?.id)
    const previous = board
    const mapChanged=fresh || next.cols!==previous.cols || next.rows!==previous.rows ||
        JSON.stringify(next.rowSpans)!==JSON.stringify(previous.rowSpans)
    if(mapChanged){
        treeFades=[]
        treeLayer=null
    }else if(JSON.stringify(next.scenery)!==JSON.stringify(previous.scenery)){
        const added=next.scenery.length-previous.scenery.length
        if(treeLayer && added>0 && JSON.stringify(next.scenery.slice(added))===JSON.stringify(previous.scenery)){
            treeLayer=buildTreeLayer(next,treeLayer)
        }else treeLayer=null
    }
    if(mapChanged || ["palette","marks","colors"].some(key=>
        JSON.stringify(next[key])!==JSON.stringify(previous[key])) ||
        (JSON.stringify(next.patches)!==JSON.stringify(previous.patches) && !onlyMyceliumGrew(previous,next) && !paintBloomChanges(previous,next))) groundLayer=null
    syncVolleyball(next,previous,mapChanged,performance.now())
    syncPlayerSteps(next,mapChanged,performance.now())
    board=next
    if(board.setFade){
        if(!previous?.setFade){
            closeMenu()
            resumeMove=null
            animation=null
        }
        volley.move=null
        volley.redMove=null
        if(board.setFade.ready){
            volley.ball=null
            resultFloaters.clear()
        }
    }
    drawSetFade(performance.now())
    const aiLaunch=board.volleyball && board.ball && (board.redAI || board.blueAI) && board.units.some(u=>
        u.id===board.ball.server && (u.volleyballTeam==="volleyball_red"?board.redAI:board.blueAI))
    if(board.volleyball && (!!board.ball!==!!previous?.ball) && ((menu && !aiLaunch) || aimingServe() || aimingLeap() || target==="scoot")) closeMenu()
    if(board.reaction==null) normalUnits=board.units
    else if(mapChanged) normalUnits=[]
    if(fresh && !actor) seatMessage("spectate")
    showOnline(next.onlinePlayers)
    showTyping(next.typing)
    tremorAt=performance.now()
    playerUnit=actor
    if(mapChanged){
        visiblePoses.clear()
        concealing.clear()
    }
    const previousActor=me
    me=controlledUnit(board.reaction)??controlledUnit(fresh?null:selectedId)??playerUnit
    syncHallucination(speakerUnit())
    $("join").hidden=true
    if(mapChanged){
        actionFloaters.length=0
        resultFloaters.clear()
        activeVfx=null
        for(const spec of Object.values(next.sporeEffects??{})){
            const image=images.get(spec?.image)
            if(image?.naturalWidth) tintedSheet(image,spec)
        }
    }
    if(next.vfx && (mapChanged || next.vfx.started!==previous.vfx?.started)){
        activeVfx={fps:14,size:80,columns:next.vfx.frames??1,rows:1,start:0,frames:1,...next.vfx,at:performance.now()}
    }
    const results=state=>state.results??(state.result?[state.result]:[])
    for(const event of results(next)){
        if(mapChanged || !results(previous).some(old=>old.id===event.id && old.started===event.started)){
            let at=performance.now()
            if(volley && next.volleySent!=null){
                at=volley.offset+event.started*1000
                if(event.id==null && volley.ball?.impactAt!=null) at=volley.at+volley.ball.impactAt*1000
                if(event.id===next.reaction && next.reaction!=null) at=Math.max(at,volley.at+next.ballClock*1000)
            }
            resultFloaters.set(event.id,{...event,at})
        }
    }
    updateSight()
    const announcements=state=>state.indicators??(state.indicator?[state.indicator]:[])
    for(const event of announcements(next)){
        if(mapChanged || !announcements(previous).some(old=>old.id===event.id && old.started===event.started && old.label===event.label)){
            announceAction(event)
        }
    }
    if(mapChanged) {
        resumeMove=null
        selectToken(null)
        if(fresh){
            chatCount=-1
            toggleChat(false)
        }
        animation=next.attack ? {...next.attack,at:performance.now()} : null
        proneAnimations.clear()
        formAnimations.clear()
        buildMap()
        fit()
        closeMenu()
    } else if(previous.revision!==board.revision) {
        if(menu || target){
            const lostActor=!me?.hp || me.id!==previousActor?.id || hiddenTokens.has(me.id)
            const reactionChanged=previous.reaction!==board.reaction &&
                (previous.reaction===previousActor?.id || board.reaction===me?.id)
            if(lostActor || reactionChanged) closeMenu()
            else if(menu) refreshWheel()
            else if(!(movementAction(target)?movementBusy():board.busy) && !validAim()) closeMenu()
        }
        for(const u of board.units){
            const old=previous.units.find(v=>v.id===u.id)
            if(!old && (u.id===next.tremor?.boss || u.portrait==="tokens/spore minion.png" || (u.summoner!=null && u.portrait==="tokens/lyn (soldier).png"))){
                formAnimations.set(u.id,{start:performance.now(),radius:0,duration:soldierPopTime})
            }else if(old && (old.diameter!==u.diameter || old.portrait!==u.portrait)){
                const start=performance.now()
                const [portrait,radius]=formPose(old,start)
                formAnimations.set(u.id,{start,portrait,radius,swap:old.diameter===u.diameter})
            }
            if(!next.volleyProne && old && old.prone!==u.prone){
                const start=performance.now()
                proneAnimations.set(u.id,{start,from:proneScale(old,start)})
            }
        }
        const moved=board.units.find(u=>!next.grapples?.some(g=>g.id===u.id && g.kind==="tug") && previous.units.some(v=>v.id===u.id && (v.x!==u.x || v.y!==u.y)))
        const swaps=(next.swaps??[]).filter(s=>!previous.swaps?.some(old=>old.id===s.id && old.started===s.started))
        const swapTime=performance.now()
        for(const event of swaps){
            const old=previous.units.find(u=>u.id===event.id)
            const current=board.units.find(u=>u.id===event.id)
            if(!old || !current || (old.x===current.x && old.y===current.y)) continue
            const [portrait,radius]=formPose(old,swapTime)
            formAnimations.set(event.id,{start:swapTime-event.elapsed*1000,portrait,radius,swap:true,source:event.source})
            if(animation?.id===event.id && animation.from) animation=null
        }
        if(previous.attack && !next.attack) animation=null
        const jumpStep=next.ball?.runFrom && next.ball.started!==previous.ball?.started && moved?.id===next.ball.server
        if(moved && moved.id!==next.ball?.smack?.id && !playerSteps.has(moved.id) && !next.setFade && !next.volleyMove && moved.id!==next.redMove?.id && !jumpStep && !swaps.some(s=>s.id===moved.id) && !next.grapples?.some(g=>g.id===moved.id && g.kind==="drag")){
            const old=previous.units.find(v=>v.id===moved.id)
            animation={id:moved.id,from:pos(old),fromCell:[old.x,old.y],at:performance.now()}
        }
        if(next.bump && !playerSteps.has(next.bump.id) && !next.volleyMove && !previous.bump) animation={...next.bump,at:performance.now()}
        if(next.attack && (!previous.attack || next.attack.started!==previous.attack.started)){
            animation={...next.attack,at:performance.now()-(next.attack.beam && next.attack.travel===0 ? 1000*(next.attack.windup+next.attack.charge) : 0)}
        }
    }
    if(selectedId!=null && !board.units.some(u=>u.id===selectedId && u.hp>0 && !hiddenTokens.has(u.id))) selectToken(null)
    let reopen=false
    const reply=board.replies.find(([id])=>id===pending?.nonce)
    if(reply){
        if(!reply[1]) notice("Action declined. Check your turn and range.")
        else if(pending.serveAim && board.shotClock?.id===me?.id && me && !board.setFade) aim(pending.kind)
        else if(pending.chat) input.value=""
        else if(pending.kind==="prone" && !board.busy) reopen=true
        if(reply[1] && pending.kind==="dash") resumeMove=pending.actor
        pending=null
    }
    if(queuedStep && (movementBusy() || target!=="move" || me?.id!==queuedStep.id)) queuedStep=null
    if(queuedStep && !movingActor() && !pending){
        const {x,y,args}=queuedStep
        queuedStep=null
        if(me.x===x && me.y===y &&
            me.moves.some(c=>c[0]===args.x && c[1]===args.y)) send("move",args)
    }
    if(resumeMove!=null && !movementBusy()) {
        if(me?.id===resumeMove && me.hp>0 && me.moves.length) aim("move")
        resumeMove=null
    }
    status(true)
    if(board.reaction!=null && (fresh || previous.reactionStarted!==board.reactionStarted)){
        countdownStart=volley && board.volleySent!=null?volley.offset+board.reactionStarted*1000:performance.now()
    }
    if(board.reaction!=null && (fresh || previous.reaction!==board.reaction ||
        (previous.attack?.pausedAt!=null && next.attack?.pausedAt==null))) reactionStart=performance.now()
    if(board.volleyball && animation?.from && previous?.reaction!=null && board.reaction==null) animation.at+=performance.now()-reactionStart
    if(previous?.reaction!=null && board.reaction==null && animation && !animation.from && next.attack?.started===previous.attack?.started){
        if(previous.attack?.pausedAt!=null) animation.at=performance.now()-previous.attack.pausedAt*1000
        else animation.at+=performance.now()-reactionStart
    }
    for(const form of formAnimations.values()){
        if(board.reaction!=null) form.paused??=performance.now()
        else if(form.paused!=null){
            form.start+=performance.now()-form.paused
            form.paused=null
        }
    }
    syncExposed(next,previous,mapChanged)
    syncBursts(next,previous,mapChanged)
    syncSpores(next,previous,mapChanged)
    syncGrowth(next,previous,mapChanged)
    syncGrapples(next,previous,mapChanged)
    updateHits(next,previous,mapChanged)
    if(me && board.reaction===me.id){
        if(board.returnTiles?.length){
            if(target!=="return_target" && !pending) aim("return_target")
        }else if(board.redirect){
            if(target!=="deflect_projectile" && !pending) aim("deflect_projectile")
        }else if(!reactionWheelOpen() && aimOption()?.menu!=="reaction" && !pending) wheel("reaction")
    }else if(board.volleyball && me?.canHold && !menu && !target && !board.busy && !aiLaunch && (fresh || !previousActor?.canHold)){
        wheel("volleyball_move")
    }else if(reopen) wheel("main")
    $("spectator").hidden=!!playerUnit
    $("profile").hidden=!playerUnit
    if(playerUnit) showActor(fresh || previousActor?.id!==me.id)
    else speakerMenu(false)
    showSpeaker()
    $("round").textContent=board.volleyball?"Rally "+board.volleyballSet:"Round "+board.round
    const order=$("initiative")
    order.replaceChildren()
    order.classList.toggle("volleyball",!!board.volleyball)
    if(board.volleyball){
        const sides=board.volleyballOrder || [0,1]
        for(const side of sides){
            const group=side===0?"volleyball_red":"volleyball_blue"
            if(side===sides[1]) order.append(node("span",sides.map(i=>board.volleyballScores[i]).join(" - ")))
            for(const u of board.units){
                if(u.volleyballTeam!==group) continue
                const slot=node("div")
                slot.setAttribute("aria-label",u.name)
                slot.append(avatar(node("img"),u.portrait))
                order.append(slot)
            }
        }
    }else{
        for(const u of board.units.filter(u=>u.hp>0 && !u.echo && u.summoner==null && (u.initiativeLeader??u.id)===u.id).sort((a,b)=>b.initiative-a.initiative)){
            const slot=node("div",null,u.id===board.turn?"turn":"")
            slot.setAttribute("aria-label",u.name)
            slot.append(avatar(node("img"),u.portrait),node("b",u.initiative))
            order.append(slot)
        }
    }

    syncSpeech(next.speech??[])
    chatHistory()
    redraw()
}
function showSpeaker(){
    const actor=speakerUnit()
    const portrait=$("sender")
    const badge=$("speaker").querySelector(".initials")
    const asPlayer=!actor || ooc
    avatar(portrait,actor?.portrait)
    portrait.hidden=asPlayer || portrait.hidden
    badge.hidden=!asPlayer
    badge.textContent=initials(playerName)
    avatar($("asCharacter").firstElementChild,actor?.portrait)
    $("asCharacter").lastElementChild.textContent=actor?.name??""
    $("asPlayer").firstElementChild.textContent=badge.textContent
    $("asPlayer").lastElementChild.textContent=playerName+" · OOC"
    $("asCharacter").setAttribute("aria-pressed",String(!asPlayer))
    $("asPlayer").setAttribute("aria-pressed",String(asPlayer))
    const speaker=asPlayer?playerName+" · OOC":actor.name
    input.placeholder="Message as "+speaker
    $("speaker").setAttribute("aria-label","Chat as "+speaker)
    form.classList.toggle("ooc",asPlayer)
}
function speakerMenu(open){
    $("speakers").hidden=!open
    $("speaker").setAttribute("aria-expanded",String(open))
}
function chooseSpeaker(asPlayer){
    ooc=asPlayer
    speakerMenu(false)
    showSpeaker()
    input.focus()
}
$("speaker").onclick=()=>{
    clearTimeout(chatTimer)
    speakerMenu($("speakers").hidden)
}
$("asPlayer").onclick=()=>chooseSpeaker(true)
$("asCharacter").onclick=()=>chooseSpeaker(false)
document.addEventListener("pointerdown",e=>{
    if(!e.target.closest("#speaker,#speakers")) speakerMenu(false)
})
const chatTimeout=10000
let chatTimer
function resetChatTimer(){
    clearTimeout(chatTimer)
    chatTimer=setTimeout(()=>{
        if(!input.value && $("speakers").hidden) toggleChat(false)
    },chatTimeout)
}
const emojiList=$("emoji")
let emojiNames={}, emojiIndex=0, serverEmoji=Object.create(null)
function applyEmoji(names,entries){
    emojiNames=names
    const next=Object.create(null)
    for(const item of entries){
        const base=item.name.toLowerCase()
        let name=base, suffix=0
        while(Object.hasOwn(emojiNames,name) || next[name]) name=base+"~"+(++suffix)
        next[name]=item
    }
    const changed=JSON.stringify(next)!==JSON.stringify(serverEmoji)
    serverEmoji=next
    if(changed && board?.chat){
        chatCount=-1
        chatHistory()
        for(const bubble of speech.values()){
            bubble.element.replaceChildren()
            appendChatText(bubble.element,bubble.text)
        }
    }
    if(document.activeElement===input) suggestEmoji()
}
function hideEmoji(){
    emojiList.hidden=true
    input.setAttribute("aria-expanded","false")
    input.removeAttribute("aria-activedescendant")
}
function highlightEmoji(index){
    const rows=emojiList.children
    emojiIndex=(index+rows.length)%rows.length
    for(const row of rows) row.setAttribute("aria-selected",String(row===rows[emojiIndex]))
    input.setAttribute("aria-activedescendant",rows[emojiIndex].id)
    rows[emojiIndex].scrollIntoView({block:"nearest"})
}
function suggestEmoji(){
    const end=input.selectionStart
    const query=input.value.slice(0,end).match(/(?:^|[^a-zA-Z0-9_]):([a-zA-Z0-9_+~-]+)$/)
    if(!query || end!==input.selectionEnd) return hideEmoji()
    const prefix=query[1].toLowerCase()
    const matches=Object.keys(serverEmoji).concat(Object.keys(emojiNames)).filter(name=>name.startsWith(prefix)).sort((a,b)=>a.length-b.length).slice(0,5)
    if(!matches.length) return hideEmoji()
    const start=end-prefix.length-1
    const stop=end+input.value.slice(end).match(/^[a-zA-Z0-9_+~-]*:?/)[0].length
    emojiList.replaceChildren()
    for(const name of matches){
        const row=node("button"), custom=serverEmoji[name]
        const glyph=custom?":"+name+":":emojiNames[name][0]
        row.type="button"
        row.id="emoji-"+name
        row.tabIndex=-1
        row.setAttribute("role","option")
        row.append(custom?emojiImage(name,custom):node("span",glyph),":"+name+":")
        row.onpointerdown=e=>e.preventDefault()
        row.onclick=()=>{
            if(input.value.length+glyph.length-(stop-start)>input.maxLength) return
            input.setRangeText(glyph,start,stop,"end")
            input.focus()
            hideEmoji()
        }
        emojiList.append(row)
    }
    emojiList.hidden=false
    input.setAttribute("aria-expanded","true")
    highlightEmoji(0)
}
input.addEventListener("blur",hideEmoji)
input.addEventListener("click",suggestEmoji)
input.addEventListener("keyup",e=>{
    if(["ArrowLeft","ArrowRight","Home","End"].includes(e.key)) suggestEmoji()
})
input.addEventListener("keydown",e=>{
    if(emojiList.hidden || e.isComposing || e.shiftKey) return
    if(!["ArrowDown","ArrowUp","Escape","Enter","Tab"].includes(e.key)) return
    e.preventDefault()
    e.stopPropagation()
    if(e.key==="Escape") hideEmoji()
    else if(e.key==="ArrowDown" || e.key==="ArrowUp") highlightEmoji(emojiIndex+(e.key==="ArrowDown"?1:-1))
    else emojiList.children[emojiIndex].click()
})
let typingTimer, typingSent=0
function stopTyping(){
    if(!typingTimer) return
    clearTimeout(typingTimer)
    typingTimer=null
    seatMessage("stopTyping")
}
function showTyping(rows=[]){
    const names=rows.filter(([id])=>id!==receipt).map(([,name])=>name)
    let label=""
    if(names.length>3) label="Several people are typing..."
    else if(names.length===1) label=names[0]+" is typing..."
    else if(names.length) label=names.slice(0,-1).join(", ")+" and "+names.at(-1)+" are typing..."
    if($("typing").textContent!==label) $("typing").textContent=label
}
input.addEventListener("blur",stopTyping)
input.addEventListener("input",()=>{
    if(!input.value.trim()) stopTyping()
    else if(live){
        const now=Date.now()
        if(!typingTimer || now-typingSent>=1500){
            seatMessage("typing")
            typingSent=now
        }
        clearTimeout(typingTimer)
        typingTimer=setTimeout(stopTyping,5000)
    }
    suggestEmoji()
    if(chatTimer && !input.value) resetChatTimer()
})
let onlineKey
function showOnline(rows){
    $("online").hidden=!rows
    if(!rows) return
    const key=JSON.stringify(rows)
    if(key===onlineKey) return
    onlineKey=key
    $("onlineCount").textContent=rows.length+" Online"
    $("onlineList").replaceChildren(...rows.map(([name,role,token])=>{
        const row=node("li")
        const badge=token && images.has(token) ? avatar(node("img"),token)
            : node("span",role==="DM"?"DM":initials(role),"initials")
        row.append(node("span",initials(name),"initials"),node("span",name),node("small","as"),badge,node("span",role))
        return row
    }))
}
function toggleOnline(open){
    if(open && mobile()) toggleChat(false)
    $("online").classList.toggle("closed",!open)
    $("onlineToggle").setAttribute("aria-expanded",String(open))
    $("onlineToggle").lastElementChild.textContent=open?"−":"+"
}
$("onlineToggle").onclick=()=>toggleOnline($("online").classList.contains("closed"))
function toggleChat(open,automatic=false) {
    if(open && mobile()) toggleOnline(false)
    clearTimeout(chatTimer)
    if(!open) {
        stopTyping()
        speakerMenu(false)
    }
    chatTimer=null
    if(open && automatic) resetChatTimer()
    $("chat").classList.toggle("closed",!open)
    $("toggle").setAttribute("aria-expanded",String(open))
    $("toggle").lastElementChild.textContent=open?"−":"+"
    if(open) $("messages").scrollTop=$("messages").scrollHeight
}
$("toggle").onclick=()=>toggleChat(chatPanel.classList.contains("closed"))
const chatResize=$("chatResize")
chatResize.onpointerdown=e=>{
    if(e.button!==0 || !e.isPrimary) return
    e.preventDefault()
    clearTimeout(chatTimer)
    const history=$("messages")
    const bottom=history.scrollHeight-history.scrollTop-history.clientHeight<2
    const width=chatPanel.offsetWidth, height=history.offsetHeight
    chatResize.setPointerCapture(e.pointerId)
    chatResize.onpointermove=move=>{
        if(move.pointerId!==e.pointerId) return
        const w=clamp(width+move.clientX-e.clientX,270,window.innerWidth-32)
        const h=clamp(height+e.clientY-move.clientY,60,window.innerHeight)
        chatPanel.style.setProperty("--chat-width",w+"px")
        chatPanel.style.setProperty("--chat-history",h+"px")
        if(bottom) history.scrollTop=history.scrollHeight
    }
    chatResize.onlostpointercapture=()=>{
        chatResize.onpointermove=chatResize.onlostpointercapture=null
    }
}
form.onsubmit=e=>{
    e.preventDefault()
    if(input.value.trim()) send(!playerUnit || ooc?"ooc":"chat",{text:input.value.trim()})
}
function hex(x,y,scale=1){
    const [cx,cy]=center(x,y), path=new Path2D()
    for(let k=0;k<6;k++) path.lineTo(cx+scale*R*Math.cos(k*Math.PI/3),cy+scale*R*Math.sin(k*Math.PI/3))
    path.closePath()
    return path
}
function bloomPreview([px,py]){
    const q=(px-R)/step, r=(py-20)/40-q/2, s=-q-r
    let x=Math.round(q), z=Math.round(r)
    const y=Math.round(s)
    const dx=Math.abs(x-q), dy=Math.abs(y-s), dz=Math.abs(z-r)
    if(dx>dy && dx>dz) x=-y-z
    else if(dy<=dz) z=-x-y
    return center(x,z+Math.floor(x/2))
}
function drawBloomAim(time,position,range,scale){
    const reach=range*scale
    if(reach>0){
        const width=Math.min(reach,bloomRingWidth)
        circle(position,reach-width/2)
        ctx.lineWidth=width
        ctx.strokeStyle="#ffffffeb"
        ctx.stroke()
    }
    const at=aimPointer && point(aimPointer)
    const visible=!!at && distance(at,position)<=range && hitTest.isPointInPath(world,...at)
    if(!bloomAim && !visible) return
    const state=bloomAim??={visible:false,at:time,initial:0}
    const duration=state.visible?bloomPopTime:bloomHideTime
    let progress=Math.min(1,Math.max(0,(time-state.at)/duration))
    const size=state.visible?state.initial+(1-state.initial)*easeOutBack(progress,bloomPopOvershoot):state.initial*(1-progress)
    if(visible!==state.visible){
        Object.assign(state,{visible,at:time,initial:size})
        progress=0
    }
    if(visible) state.preview=bloomPreview(at)
    if(progress<1) redraw()
    if(size<=.01) return
    circle(state.preview,areaRadii[aimedAbility()]*size)
    ctx.fillStyle="#e74c3c6e"
    ctx.fill()
}
function gridLineColor(){
    return board.palette ? "rgb("+board.palette.line.join(",")+")" : "#78788e"
}
function onlyMyceliumGrew(previous,next){
    const cells=next.patches?.mycelium?.cells
    if(!cells || !next.growth?.length) return false
    const old=previous.patches?.mycelium?.cells??[]
    const added=new Set(next.growth.filter(e=>e.kind==="mycelium").map(e=>e.cell.join(",")))
    const known=new Set(old.map(cell=>cell.join(",")))
    if(cells.length<=known.size) return false
    for(const cell of cells){
        const key=cell.join(",")
        if(!known.delete(key) && !added.has(key)) return false
    }
    return !known.size && JSON.stringify({...previous.patches,mycelium:null})===JSON.stringify({...next.patches,mycelium:null})
}
const terrainKinds=["deep_forest","flowerbed","mycelium","mushroom_forest_grass","withered_grass"]
const growth=new Map()
function syncGrowth(next,previous,fresh){
    const now=performance.now()
    if(fresh) growth.clear()
    if(previous?.reaction!=null && next.reaction==null){
        for(const event of growth.values()) event.at+=now-reactionStart
    }
    for(const event of next.growth??[]){
        const key=event.kind+event.cell
        if(!fresh && previous.growth?.some(old=>old.kind+old.cell===key && old.started===event.started)) continue
        if(terrainKinds.includes(event.kind)){
            for(const kind of terrainKinds) growth.delete(kind+event.cell)
        }
        const at=next.reaction!=null?reactionStart:now
        const animation={...event,at:at-event.elapsed*1000,scale:event.startScale??0}
        if(event.fadingProp){
            growth.delete("canopy"+event.cell)
            const old=treeFades.find(tree=>tree.key===event.fadingProp[0]+":"+event.cell)
            animation.opacity=old?.alpha??1
            animation.sprite=old?.paint
        }
        growth.set(key,animation)
    }
}
function updateGrowth(time){
    for(const [key,event] of growth){
        const progress=(time-event.at)/(event.duration*1000)
        if(progress>=1){
            growth.delete(key)
            if(terrainKinds.includes(event.kind) && groundLayer){
                const ground=groundLayer.getContext("2d")
                paintGrowingTile(ground,event.cell,1,event.kind)
                for(const [cell,kind] of board.marks??[]){
                    if(cell[0]!==event.cell[0] || cell[1]!==event.cell[1]) continue
                    const [r,g,b,a]=board.colors[kind]
                    ground.fillStyle="rgba("+[r,g,b,a/255].join(",")+")"
                    ground.fill(hex(...cell))
                }
            }
        }else{
            const start=event.startScale??0
            event.scale=event.fadingProp?1-Math.max(0,progress):start+(1-start)*easeOutBack(progress,event.overshoot)
            if(board.reaction==null) redraw()
        }
    }
}
const myceliumTextures=new WeakMap()
function myceliumTexture(image,size){
    const pixels=Math.round(size*treeResolution)
    let texture=myceliumTextures.get(image)
    if(texture?.width===pixels) return texture
    texture=document.createElement("canvas")
    texture.width=texture.height=pixels
    const c=texture.getContext("2d")
    c.imageSmoothingQuality="high"
    c.drawImage(image,0,0,pixels,pixels)
    myceliumTextures.set(image,texture)
    return texture
}
function paintGrowingTile(ctx,cell,scale,kind){
    const tile=board.patches?.[kind]
    if(!tile) return
    const image=images.get(tile.image)
    const path=hex(...cell,scale)
    ctx.save()
    ctx.fillStyle="rgb("+tile.fill.join(",")+")"
    ctx.fill(path)
    ctx.strokeStyle="rgb("+tile.line.join(",")+")"
    ctx.lineWidth=scale
    ctx.stroke(path)
    if(image?.naturalWidth){
        const [x,y]=center(...cell), size=40*tile.image_scale
        const width=size*scale
        ctx.clip(hex(...cell,scale*39/40))
        ctx.globalAlpha=Math.round(255*(tile.image_opacity??1))/255
        ctx.drawImage(myceliumTexture(image,size),x-width/2,y-width/2,width,width)
    }
    ctx.restore()
}
let baseTiles=[], groundLayer=null, blindGrid=null
function paintGroundPatch(ctx,patch){
    const image=images.get(patch.image)
    const size=40*(patch.image_scale??1)
    ctx.fillStyle="rgb("+patch.fill.join(",")+")"
    ctx.strokeStyle="rgb("+patch.line.join(",")+")"
    const path=new Path2D()
    const cells=patch.cells
    for(const cell of cells) path.addPath(hex(...cell))
    ctx.fill(path)
    if(image?.naturalWidth){
        ctx.save()
        ctx.clip(path)
        for(const cell of cells){
            const [x,y]=center(...cell)
            ctx.drawImage(image,x-size/2,y-size/2,size,size)
        }
        if(patch.image_opacity<1){
            ctx.globalAlpha=1-patch.image_opacity
            ctx.fill(path)
        }
        ctx.restore()
    }
    ctx.stroke(path)
}
function paintBloomChanges(previous,next){
    if(!groundLayer) return false
    const changes=[]
    const covered=new Set()
    const removed=new Set()
    const kinds=new Set([...Object.keys(previous.patches??{}),...Object.keys(next.patches??{})])
    for(const kind of kinds){
        const before=previous.patches?.[kind], after=next.patches?.[kind]
        if(!terrainKinds.includes(kind)){
            if(JSON.stringify(before)!==JSON.stringify(after)) return false
            continue
        }
        const known=new Set((before?.cells??[]).map(String))
        const cells=[]
        for(const cell of after?.cells??[]){
            covered.add(String(cell))
            if(!known.delete(String(cell))) cells.push(cell)
        }
        for(const key of known) removed.add(key)
        if(cells.length) changes.push({...after,cells})
    }
    for(const key of removed) if(!covered.has(key)) return false
    const changed=new Set(changes.flatMap(patch=>patch.cells.map(String)))
    if(next.marks?.some(([cell])=>changed.has(String(cell)))) return false
    const ctx=groundLayer.getContext("2d")
    const animating=new Set((next.growth??[]).filter(e=>terrainKinds.includes(e.kind)).map(e=>String(e.cell)))
    for(const patch of changes){
        const cells=patch.cells.filter(cell=>!animating.has(String(cell)))
        if(cells.length) paintGroundPatch(ctx,{...patch,cells})
    }
    return true
}
function buildGroundLayer(){
    const layer=mapLayer()
    const ctx=layer.getContext("2d")
    ctx.lineWidth=1
    ctx.fillStyle=board.palette ? "rgb("+board.palette.fill.join(",")+")" : "#22262e"
    ctx.fill(world)
    for(const [color,x,y,w,h] of board.palette?.court??[]){
        ctx.fillStyle="rgb("+color.join(",")+")"
        ctx.fillRect(x,y,w,h)
    }
    ctx.strokeStyle=gridLineColor()
    ctx.stroke(world)
    const patches=Object.values(board.patches??{})
    if(baseTiles.length) patches.unshift({...board.palette,cells:baseTiles})
    for(const patch of patches){
        if(patch===board.patches?.mycelium){
            for(const cell of patch.cells){
                if(!growth.has("mycelium"+cell)) paintGrowingTile(ctx,cell,1,"mycelium")
            }
            continue
        }
        const kind=growth.size && terrainKinds.find(key=>patch===board.patches?.[key])
        if(kind){
            const cells=patch.cells.filter(cell=>!growth.has(kind+cell))
            if(kind==="flowerbed"){
                const grass=patch.cells.filter(cell=>growth.has(kind+cell) && !growth.get(kind+cell).doubleBloom)
                if(grass.length) paintGroundPatch(ctx,{...patch,image:null,cells:grass})
            }
            if(cells.length) paintGroundPatch(ctx,{...patch,cells})
        }else paintGroundPatch(ctx,patch)
    }
    for(const [cell,kind] of board.marks??[]){
        const [r,g,b,a]=board.colors[kind]
        ctx.fillStyle="rgba("+[r,g,b,a/255].join(",")+")"
        ctx.fill(hex(...cell))
    }
    return layer
}
function insideBoard(x,y){
    if(y<0 || y>=board.rows || x<0 || x>=board.cols) return false
    const span=board.rowSpans?.[y]
    return !span || (x>=span[0] && x<=span[1] && (x-span[0])%(span[2]??1)===0)
}
function buildBlindGrid(){
    const layer=mapLayer()
    const paint=layer.getContext("2d")
    paint.strokeStyle="#78808e"
    paint.stroke(world)
    const border=new Path2D()
    for(let y=0;y<board.rows;y++) for(let x=0;x<board.cols;x++){
        if(!insideBoard(x,y)) continue
        const down=y+(x&1)
        const adjacent=[[x+1,down],[x,y+1],[x-1,down],[x-1,down-1],[x,y-1],[x+1,down-1]]
        const [cx,cy]=center(x,y)
        for(let k=0;k<6;k++){
            if(insideBoard(...adjacent[k])) continue
            const a=k*Math.PI/3,b=(k+1)*Math.PI/3
            border.moveTo(cx+R*Math.cos(a),cy+R*Math.sin(a))
            border.lineTo(cx+R*Math.cos(b),cy+R*Math.sin(b))
        }
    }
    paint.lineWidth=2
    paint.strokeStyle="#d2d6de"
    paint.stroke(border)
    return layer
}
function buildMap(){
    blindGrid=null
    strainBorder=null
    mapWidth=2*R+(board.cols-1)*step
    mapHeight=40*board.rows+20
    world=new Path2D()
    baseTiles=[]
    for(let x=0;x<board.cols;x++) for(let y=0;y<board.rows;y++){
        if(!insideBoard(x,y)) continue
        world.addPath(hex(x,y))
        if(board.palette?.image) baseTiles.push([x,y])
    }
}
function resize(){
    const old=[width/2,height/2]
    width=canvas.clientWidth
    height=canvas.clientHeight
    dpr=Math.min(3,devicePixelRatio)
    canvas.width=width*dpr
    canvas.height=height*dpr
    floaters.canvas.width=canvas.width
    floaters.canvas.height=canvas.height
    if(world){
        view.x+=width/2-old[0]
        view.y+=height/2-old[1]
        redraw()
    }
}
function fit(){
    if(!world) return
    view.z=Math.min((width-38)/mapWidth,(height-90)/mapHeight,2)
    view.x=(width-mapWidth*view.z)/2
    view.y=(height-mapHeight*view.z)/2
    redraw()
}
function zoom(old,now,z){
    const [x,y]=point(old)
    view.z=clamp(z,Math.min(.35,(width-38)/mapWidth,(height-90)/mapHeight),4)
    view.x=clamp(now[0]-x*view.z,width/2-mapWidth*view.z,width/2)
    view.y=clamp(now[1]-y*view.z,height/2-mapHeight*view.z,height/2)
    redraw()
}
function scaleBy(k){
    if(!world || !board) return
    const p=me?screen(pos(me)):[width/2,height/2]
    zoom(p,p,view.z*k)
}
$("in").onclick=()=>scaleBy(1.2)
$("out").onclick=()=>scaleBy(1/1.2)
$("fit").onclick=fit
function circle(p,r){
    ctx.beginPath()
    ctx.arc(...p,r,0,Math.PI*2)
}
const treeResolution=2, treeFadeTime=300, treeFadeOvershoot=1.2, treeCoverAlpha=.25
const propTintTime=500
let treeLayer=null, treeFades=[], treeCoverage=null, treeTints=null
function mapLayer(){
    const layer=document.createElement("canvas")
    layer.width=Math.ceil(mapWidth)*treeResolution
    layer.height=Math.ceil(mapHeight)*treeResolution
    layer.getContext("2d").scale(treeResolution,treeResolution)
    return layer
}
function buildTreeLayer(state=board,layer=null){
    if(!state.scenery.every(([key])=>images.get(key)?.naturalWidth)) return null
    const trunks=new Set((state.treeCenters??[]).map(cell=>cell.join(",")))
    const previous=new Map(treeFades.map(tree=>[tree.key,tree]))
    treeFades=state.scenery.map(([key,col,row,angle,diameter])=>{
        const [x,y]=center(col,row)
        const initial=growth.get("canopy"+[col,row])?.startScale??1
        const pad=Math.ceil(diameter*Math.max(initial,1)/Math.SQRT2)+1
        const marker=trunks.has(col+","+row) && key!=="battlemap/mushroom.png"?hex(col,row):null
        if(marker && diameter===7*40){
            for(const cell of state.treeCenters){
                const d=distance(center(...cell),[x,y])
                if(d>0 && d<=40.01) marker.addPath(hex(...cell))
            }
        }
        const id=key+":"+col+","+row
        const old=previous.get(id)
        if(layer && old) return old
        return {key:id,x,y,pad,diameter,angle,marker,sprite:images.get(key),alpha:null,
            growthKey:key==="battlemap/mushroom.png"?"mushroom"+[col,row]:null,
            canopyKey:marker?"canopy"+[col,row]:null,
            origin:old?.origin??1,target:old?.target??1,start:old?.start??0}
    })
    treeCoverage=null
    layer??=mapLayer()
    if(treeFades.some(tree=>tree.growthKey)) layer.mushrooms??=mapLayer()
    return layer
}
function treeOpacity(tree,time){
    const amount=easeOutBack((time-tree.start)/treeFadeTime,treeFadeOvershoot)
    return Math.min(1,tree.origin+(tree.target-tree.origin)*amount)
}
function updatePropTint(tree,tint,time){
    const target=tint?tintedSheet(tree.sprite,{tint}):tree.sprite
    if(target!==tree.tintTarget){
        tree.tintFrom=tree.paint??tree.sprite
        tree.tintTarget=target
        tree.tintStart=time
        if(tree.tintFrom===tree.mix) tree.mix=null
    }
    const p=Math.min(1,Math.max(0,(time-tree.tintStart)/propTintTime))
    if(p===1 || tree.tintFrom===target){
        tree.paint=target
        tree.tintFrom=target
        tree.mix=null
        return false
    }
    if(!tree.mix){
        tree.mix=document.createElement("canvas")
        tree.mix.width=tree.sprite.naturalWidth
        tree.mix.height=tree.sprite.naturalHeight
    }
    const amount=p*p*(3-2*p)
    const c=tree.mix.getContext("2d")
    c.globalCompositeOperation="copy"
    c.globalAlpha=1-amount
    c.drawImage(tree.tintFrom,0,0)
    c.globalCompositeOperation="lighter"
    c.globalAlpha=amount
    c.drawImage(target,0,0)
    tree.paint=tree.mix
    return true
}
function updateTrees(tokens,time){
    if(movementSounds.length){
        const heard=movementSounds.filter(s=>soundAge(s,time)<s.duration)
        if(heard.length) tokens=tokens.concat(heard.map(s=>[...s.point,s.diameter/2]))
    }
    const tints=speakerUnit()?.propTints
    if(treeCoverage && treeTints===tints && !growth.size && tokens.length===treeCoverage.length &&
       tokens.every(([x,y,r],i)=>{
           const old=treeCoverage[i]
           return old[0]===x && old[1]===y && old[2]===r && old[3]===board.units[i]?.aboveMushrooms
       })) return
    const dirty=[]
    let moving=!!growth.size
    treeTints=tints
    for(const [index,tree] of treeFades.entries()){
        const previous=tree.paint
        const blending=updatePropTint(tree,tints?.[index],time)
        if(blending){
            moving=true
            redraw()
        }
        const covered=tokens.some(([x,y,r],i)=>{
            if(!r || (tree.growthKey && (!board.units[i] || board.units[i].aboveMushrooms))) return false
            const dx=tree.x-x, dy=tree.y-y, reach=tree.diameter/2+r-.01
            return dx*dx+dy*dy<reach*reach
        })
        const target=covered?treeCoverAlpha:1
        if(target!==tree.target){
            tree.origin=treeOpacity(tree,time)
            tree.target=target
            tree.start=time
        }
        const alpha=treeOpacity(tree,time)
        const scale=growth.get(tree.growthKey??tree.canopyKey)?.scale??1
        if(blending || previous!==tree.paint || alpha!==tree.alpha || scale!==tree.scale){
            tree.scale=scale
            tree.alpha=alpha
            dirty.push(tree)
        }
        if(time-tree.start<treeFadeTime && tree.origin!==tree.target){
            moving=true
            redraw()
        }
    }
    treeCoverage=moving?null:tokens.map((bounds,i)=>[...bounds,board.units[i]?.aboveMushrooms])
    if(!dirty.length) return
    if(treeLayer.mushrooms){
        paintTrees(treeLayer.mushrooms,dirty.filter(tree=>tree.growthKey),true)
        paintTrees(treeLayer,dirty.filter(tree=>!tree.growthKey),false)
    }else paintTrees(treeLayer,dirty,null)
}
function paintTrees(layer,dirty,mushrooms){
    if(!dirty.length) return
    const trees=layer.getContext("2d")
    trees.save()
    trees.beginPath()
    for(const {x,y,pad} of dirty) trees.rect(Math.floor(x)-pad,y-pad,2*pad+1,2*pad)
    trees.clip()
    trees.clearRect(0,0,Math.ceil(mapWidth),Math.ceil(mapHeight))
    for(const {x,y,pad,alpha,angle,paint,diameter,marker,scale,growthKey} of treeFades){
        if(mushrooms!==null && !!growthKey!==mushrooms) continue
        if(!dirty.some(t=>Math.abs(t.x-x)<=pad+t.pad && Math.abs(t.y-y)<=pad+t.pad)) continue
        trees.save()
        if(alpha<1 && marker){
            trees.fillStyle="#000"
            trees.fill(marker)
            trees.strokeStyle=gridLineColor()
            trees.stroke(marker)
        }
        trees.globalAlpha=alpha
        trees.translate(x,y)
        trees.scale(scale,scale)
        trees.rotate(angle*Math.PI/180)
        trees.drawImage(paint,-diameter/2,-diameter/2,diameter,diameter)
        trees.restore()
    }
    trees.restore()
}
const labelOpenTime=380, labelOvershoot=2.2
const hitVisuals=new Map()
const flashTime=1000, closeTime=220, closeAnticipation=1.2
const hitShakeTime=350, hitShakeAmplitude=6, hitShakeCycles=5
const gazeStarts=new Map()
function drawGazes(time,bounds){
    const spec=board.gazeVfx
    if(!spec || !gazeStarts.size) return
    const image=images.get(spec.image)
    const duration=spec.fadeIn+spec.hold+spec.fadeOut
    for(const [id,event] of gazeStarts){
        const age=Math.max(0,(time-event.at)/1000)
        if(age>=duration){
            gazeStarts.delete(id)
            continue
        }
        const bound=bounds[board.units.findIndex(u=>u.id===id)]
        if(!bound?.[2] || hiddenTokens.has(id) || !image?.naturalWidth) continue
        const [x,y,radius]=bound
        const size=2*radius*spec.scale
        ctx.save()
        ctx.globalAlpha=Math.min(1,age/spec.fadeIn,(duration-age)/spec.fadeOut)
        ctx.drawImage(image,x-size/2,y-size/2,size,size)
        ctx.restore()
        if(board.reaction==null) redrawEye(spec,age)
    }
}
function updateHits(next,previous,fresh){
    const now=performance.now()
    if(fresh){
        hitVisuals.clear()
        gazeStarts.clear()
    }
    else if(previous.reaction!=null && next.reaction==null){
        for(const gaze of gazeStarts.values()) gaze.at+=now-reactionStart
        for(const hit of hitVisuals.values()){
            hit.at+=now-reactionStart
            hit.opened+=now-reactionStart
        }
    }
    for(const event of next.gazes??[]){
        if(!fresh && previous.gazes?.some(g=>g.id===event.id && g.started===event.started)) continue
        gazeStarts.set(event.id,{at:next.reaction!=null?reactionStart:now})
    }
    for(const event of next.hits??[]){
        if(!fresh && previous.hits?.some(h=>h.id===event.id && h.started===event.started)) continue
        const at=next.reaction!=null?reactionStart:now
        const opened=hitVisuals.get(event.id)?.opened??at
        hitVisuals.set(event.id,{...event,at,opened})
    }
}
function drawTokenInfo(u,p,radius,time,hit,selected){
    const opened=hit ? (selected?Math.min(labelStarted,hit.opened):hit.opened) : labelStarted
    const progress=(time-opened)/labelOpenTime
    const elapsed=hit?Math.max(0,time-hit.at):0
    if(progress<1) redraw()
    const zoom=Math.max(1,view.z)
    const closing=hit && !selected ? easeOutBack((flashTime+closeTime-elapsed)/closeTime,closeAnticipation) : 1
    const scale=zoom*easeOutBack(progress,labelOvershoot)*closing
    if(scale<.02) return
    const [x,y]=screen(p)
    radius*=view.z
    if(x< -radius || x>width+radius || y< -radius || y>height+radius) return
    const points=u.kiEnergy || u.spellPoints
    const barHeight=points?9:18
    const border=points?1:2, inner=72-2*border
    const spacing=barHeight+2
    const extra=spacing*((points?1:0)+(u.eyeStrain?1:0))
    const below=u.y===0 || y-radius<(barHeight+4+extra)*zoom
    const offset=4+barHeight/2
    const barY=below ? y+radius+offset*scale : y-radius-(offset+extra)*scale
    const nameY=below ? barY+(barHeight/2+9.5+extra)*scale :
        u.y===board.rows-1 || y+radius+19*zoom>height ? barY-(barHeight/2+9.5)*scale : y+radius+9.5*scale
    const barX=clamp(x,36*scale,width-36*scale)
    ctx.save()
    const bars=[]
    if(u.stamina){
        const [remaining,maximum]=u.stamina
        const value=u.id===me?.id && health?.stamina ? health.value : remaining
        bars.push([barY,Math.round(value)+"/"+maximum,resourceColors.ki,value/Math.max(1,maximum),0])
    }else{
        const left=hit?Math.max(0,1-elapsed/flashTime)**3:0
        const hp=hit ? u.hp+(hit.hp-u.hp)*left : u.id===me?.id && health ? health.value : u.hp
        const temp=(u.temp??0)*(1-left)+(hit?.temp??0)*left
        const ratio=clamp(hp/Math.max(1,u.max),0,1)
        const [color,label]=ratio>=.9999?["#2ecc71","Healthy"]:ratio>.5?["#f1c40f","Injured"]:ratio>.15?["#e67e22","Bloodied"]:["#e74c3c","Critical"]
        const caption=u.hiddenHp?label:Math.round(hp)+"/"+u.max+(Math.round(temp)?" ("+Math.round(temp)+")":"")
        bars.push([barY,caption,color,ratio,Math.min(1,temp/u.max)])
    }
    if(points){
        const sp=u.id===me?.id && spellHealth ? spellHealth.value : points.value
        bars.push([barY+spacing*scale,Math.round(sp)+"/"+points.max,u.kiEnergy?resourceColors.ki:resourceColors.sp,sp/points.max,0])
    }
    if(u.eyeStrain){
        const eye=u.id===me?.id && strainHealth ? strainHealth.value : u.eyeStrain.value
        bars.push([barY+extra*scale,Math.round(eye)+"/"+u.eyeStrain.max,resourceColors.strain,eye/u.eyeStrain.max,0,"#561b21"])
    }
    ctx.setTransform(dpr*scale,0,0,dpr*scale,barX*dpr,barY*dpr)
    for(const [center,,tint,fraction,overlay,track="#282c36eb"] of bars){
        for(const [fill,inset,w] of [["#0c0e14eb",0,72],[track,border,inner],[tint,border,inner*fraction],["#ecf0f6",border,inner*overlay]]){
            if(w<1) continue
            ctx.beginPath()
            ctx.roundRect(-36+inset,(center-barY)/scale-barHeight/2+inset,w,barHeight-2*inset,barHeight/2-inset)
            ctx.fillStyle=fill
            ctx.fill()
        }
    }
    if(scale>.25){
        ctx.textAlign="center"
        ctx.textBaseline="middle"
        ctx.strokeStyle="#000"
        ctx.fillStyle="#fff"
        ctx.lineWidth=2
        ctx.lineJoin="round"
        const captions=bars.map(([center,text])=>[text,points?9:13,barX,center,60])
        captions.push([u.name,15,x,nameY,144])
        for(const [caption,size,cx,cy,limit] of captions){
            ctx.font=size+"px system-ui"
            const half=Math.min(limit,ctx.measureText(caption).width)*scale/2
            const lx=(clamp(cx,half,width-half)-barX)/scale, ly=(cy-barY)/scale
            ctx.strokeText(caption,lx,ly,limit)
            ctx.fillText(caption,lx,ly,limit)
        }
    }
    ctx.restore()
}
let activeVfx=null
function drawVfx(time){
    const v=activeVfx
    const frame=Math.floor(Math.max(0,time-v.at)*v.fps/1000)
    if(frame>=v.frames){
        activeVfx=null
        return
    }
    if(!hiddenTokens.has(v.id)) drawVfxFrame(v,frame,v.point,Math.max(0,time-v.at)/1000)
}
const tintedSheets=new WeakMap()
function tintedSheet(image,spec){
    if(!spec.tint && !spec.white_tint && spec.green_tint==null) return image
    const tint=spec.green_tint
    const key=spec.tint?.join(",")??(spec.white_tint?"white":tint)
    if(!tintedSheets.has(image)) tintedSheets.set(image,new Map())
    const cache=tintedSheets.get(image)
    if(cache.has(key)) return cache.get(key)
    const sheet=document.createElement("canvas")
    sheet.width=image.naturalWidth
    sheet.height=image.naturalHeight
    const c=sheet.getContext("2d")
    c.drawImage(image,0,0)
    const pixels=c.getImageData(0,0,sheet.width,sheet.height)
    const data=pixels.data
    for(let i=0;i<data.length;i+=4){
        if(spec.white_tint || spec.tint){
            const light=.4*data[i]+.5*data[i+1]+.1*data[i+2]
            data[i]=light*(spec.tint?.[0]??1)
            data[i+1]=light*(spec.tint?.[1]??1)
            data[i+2]=light*(spec.tint?.[2]??1)
        }else{
            data[i+1]=data[i]
            data[i]=tint*data[i]+(1-tint)*data[i+2]
        }
    }
    c.putImageData(pixels,0,0)
    cache.set(key,sheet)
    return sheet
}
function drawVfxFrame(v,frame,[x,y],age){
    if(board.reaction==null || v===activeVfx){
        if(v.fadeIn) redrawEye(v,age)
        else if(v.shake && age<v.shake.duration) redraw()
        else redrawAfter((frame+1)/v.fps-age)
    }
    const image=images.get(v.image)
    if(!image?.naturalWidth) return
    const w=image.naturalWidth/v.columns, h=image.naturalHeight/v.rows
    const index=frame+(v.start??0)
    const source=tintedSheet(image,v)
    if(v.fadeIn){
        ctx.save()
        ctx.globalAlpha=Math.min(1,age/v.fadeIn,(v.fadeIn+v.hold+v.fadeOut-age)/v.fadeOut)
    }
    ctx.drawImage(source,index%v.columns*w,Math.floor(index/v.columns)*h,w,h,
        x-v.size/2,y-v.size/2,v.size,v.size)
    if(v.fadeIn) ctx.restore()
}

const resultFloaters=new Map()
function boltPoint(path,t){
    const k=Math.min(Math.floor(t),path.length-2)
    return path[k].map((v,j)=>v+(path[k+1][j]-v)*(t-k))
}
function drawGuidingBolt(path,progress){
    const end=path.length-1, head=clamp(progress,0,1)*end
    const tail=Math.min(end*.24,72/(distance(path[0],path[end])||1)*end,head)
    const points=[]
    for(let i=0;i<=8;i++){
        points.push(boltPoint(path,head-tail*(1-i/8)))
    }
    ctx.save()
    ctx.lineCap="round"
    for(const [color,width] of [["#f491196e",10],["#ffda59",5],["#ffffe8",2]]){
        ctx.strokeStyle=color
        for(let i=1;i<=8;i++){
            ctx.lineWidth=Math.max(1,width*i/8)
            ctx.beginPath()
            ctx.moveTo(...points[i-1])
            ctx.lineTo(...points[i])
            ctx.stroke()
        }
    }
    for(const [color,radius] of [["#ffb92464",11],["#ffda59",7],["#ffffec",4]]){
        ctx.fillStyle=color
        circle(points[8],radius)
        ctx.fill()
    }
    ctx.restore()
}
function drawResultFloater(ctx,time,f){
    const elapsed=Math.max(0,(time-f.at)/1000)
    if(elapsed>=f.duration){
        resultFloaters.delete(f.id)
        return
    }
    redraw()
    if(f.hidden) return
    const progress=elapsed/f.duration
    const zoom=clamp(view.z,1,2)
    const scale=zoom*easeOutBack(elapsed/f.pop,f.overshoot)
    const [x,y]=screen(f.point)
    if(scale<.02 || x<0 || x>width || y<0 || y>height) return
    let rise=f.rise*(1-(1-progress)**2)*zoom
    if(board.volleyball){
        const gap=f.id==null?0:30*zoom+(menu && me?.id===f.id?wheelRadius():0)
        rise+=gap
        if(y<gap+50*zoom) rise=-rise
        rise=Math.max(rise,y-height+16*scale)
    }
    const cy=Math.max((f.modifier?34:16)*scale,y-rise)
    ctx.save()
    ctx.setTransform(dpr*scale,0,0,dpr*scale,x*dpr,cy*dpr)
    ctx.globalAlpha=Math.min(1,2-2*progress)
    ctx.textAlign="center"
    ctx.textBaseline="middle"
    ctx.lineWidth=4
    ctx.lineJoin="round"
    ctx.strokeStyle="#000"
    function write(text,size,color,dx,dy){
        ctx.font=size+"px system-ui"
        const half=ctx.measureText(text).width/2
        const left=clamp(dx,half-x/scale,(width-x)/scale-half)
        ctx.fillStyle=color
        ctx.strokeText(text,left,dy)
        ctx.fillText(text,left,dy)
        return half
    }
    const half=write(f.label,28,f.color,0,0)
    if(f.modifier) write(f.modifier,15,/Resisted|Immune/.test(f.modifier)?f.color:"#fff",0,-23)
    if(f.crit){
        ctx.font="22px system-ui"
        const badge=ctx.measureText("CRIT").width/2
        const offset=half+6+badge
        write("CRIT",22,"#fff",x+(offset+badge)*scale>width?-offset:offset,0)
    }
    ctx.restore()
}
const actionFloaters=[]
const announcementStyles={attack:["ATTACK","#ff6b6b"],action:["ACTION","#ffd166"],bonus:["BONUS ACTION","#5dade2"],free:["FREE ACTION","#6fdc8c"]}
const announcementTiming={duration:1.5,pop:.3,overshoot:2.5,fade:.5,rise:16}
const announcementStack=46
function announceAction(event){
    const index=actionFloaters.findIndex(f=>f.id===event.id && f.label===event.label && (f.tag===event.tag || !event.tag))
    if(index>=0) actionFloaters.splice(index,1)
    actionFloaters.unshift({...event,at:performance.now()})
    redraw()
}
const speech=new Map()
function syncSpeech(lines){
    for(const [id,bubble] of speech){
        if(!lines.some(line=>line.id===id && line.started===bubble.started)){
            bubble.element.remove()
            speech.delete(id)
        }
    }
    for(const line of lines){
        if(speech.has(line.id)) continue
        const element=node("div",null,"speech")
        appendChatText(element,line.text)
        $("floaters").before(element)
        speech.set(line.id,{...line,element,until:performance.now()+1000*line.remaining})
    }
}
function drawSpeech(bounds,time){
    for(const [id,bubble] of speech){
        const index=board.units.findIndex(u=>u.id===id)
        const el=bubble.element
        if(index<0 || time>=bubble.until){
            el.remove()
            speech.delete(id)
            continue
        }
        redraw()
        const [px,py,r]=bounds[index]
        const [x,y]=screen([px,py])
        el.hidden=!r || x<0 || x>width || y<0 || y>height
        if(el.hidden) continue
        let gap=r*view.z+9
        if(menu && me?.id===id) gap=Math.max(gap,wheelRadius()+10)
        else if(selectedId===id || hitVisuals.has(id)) gap+=40*clamp(view.z,1,2)
        const w=el.offsetWidth,h=el.offsetHeight
        const top=y-gap-h<0?y+gap:y-gap-h
        el.style.left=clamp(x-w/2,4,width-w-4)+"px"
        el.style.top=clamp(top,0,height-h)+"px"
        el.style.opacity=clamp((bubble.until-time)/(1000*bubble.fade),0,1)
    }
}
function drawActionFloater(ctx,time,bounds,f,level){
    const elapsed=Math.max(0,(time-f.at)/1000)
    redraw()
    const [px,py,radius]=bounds
    const [x,y]=screen([px,py])
    const zoom=clamp(view.z,1,2)
    const scale=zoom*easeOutBack(elapsed/f.pop,f.overshoot)
    if(scale<.02 || x<0 || x>width || y<0 || y>height) return
    const rise=f.rise*(1-(1-elapsed/f.duration)**2)
    const gap=(selectedId===f.id && !menu) || hitVisuals.has(f.id) ? 46 : 24
    const wheelSpace=menu && f.id===me?.id ? wheelRadius()+24*zoom : 0
    const resultFloater=resultFloaters.get(f.id)
    if(resultFloater){
        f.resultShift=Math.max(f.resultShift??0,resultFloater.shift)
        f.resultRise=resultFloater.rise
    }
    const resultSpace=f.resultShift==null ? 0 : f.resultShift*view.z+(f.resultRise+announcementStack)*zoom
    const offset=Math.max(radius*view.z+gap*zoom,wheelSpace,resultSpace)+level*announcementStack*zoom
    const below=y<offset+(f.rise+22)*zoom && y<height/2
    const cy=below ? y+offset+(18+rise)*zoom : y-offset-rise*zoom
    ctx.save()
    ctx.font="22px system-ui"
    const half=Math.min(width/2,ctx.measureText(f.label).width*scale/2+5)
    const cx=clamp(x,half,width-half)
    ctx.setTransform(dpr*scale,0,0,dpr*scale,cx*dpr,clamp(cy,22*zoom,height-22*zoom)*dpr)
    ctx.globalAlpha=Math.min(1,(f.duration-elapsed)/f.fade)
    ctx.textAlign="center"
    ctx.textBaseline="middle"
    ctx.lineWidth=4
    ctx.lineJoin="round"
    ctx.strokeStyle="#000"
    ctx.fillStyle=f.color
    const lines=f.tag ? [[f.tag,12,-12],[f.label,22,7]] : [[f.label,22,0]]
    for(const [text,size,dy] of lines){
        ctx.font=size+"px system-ui"
        ctx.strokeText(text,0,dy)
        ctx.fillText(text,0,dy)
    }
    ctx.restore()
}
let queuedStep=null, resumeMove=null, frame=0, floatersDirty=false
let effectTimer=0, effectDelay=Infinity
function redrawAfter(seconds){
    if(seconds<=0) return redraw()
    if(seconds>=effectDelay || frame) return
    clearTimeout(effectTimer)
    effectDelay=seconds
    effectTimer=setTimeout(redraw,seconds*1000)
}
function redrawEye(spec,age){
    if(age<spec.fadeIn) redraw()
    else redrawAfter(spec.fadeIn+spec.hold-age)
}
function redraw(){
    if(!frame) frame=requestAnimationFrame(draw)
}
const whipAmplitude=8, whipWaves=3, whipSegments=40
function whipCaster(target){
    if(target.restrainedBy==null || !target.hp || hiddenTokens.has(target.restrainedBy)) return null
    return board.units.find(u=>u.id===target.restrainedBy && u.hp>0)
}
function drawWhips(elapsed,tokenBounds){
    const attack=board.attack
    const casting=attack?.key==="thorn_whip" && (!attack.resolved || attack.missed || board.reaction!=null)
    if(!casting && !board.units.some(u=>u.restrainedBy!=null)) return
    ctx.save()
    ctx.strokeStyle="#0e2520"
    ctx.lineWidth=4
    ctx.beginPath()
    for(const target of board.units){
        const caster=whipCaster(target)
        if(!caster) continue
        const start=formAnimations.get(caster.id)?.source?pos(caster):tokenBounds[board.units.indexOf(caster)].slice(0,2)
        const end=tokenBounds[board.units.indexOf(target)].slice(0,2)
        const length=distance(start,end)
        if(!length) continue
        const inset=Math.min(12,length/4)/length
        const dx=(end[0]-start[0])*inset,dy=(end[1]-start[1])*inset
        ctx.moveTo(start[0]+dx,start[1]+dy)
        ctx.lineTo(end[0]-dx,end[1]-dy)
    }
    if(casting){
        const start=pos(board.units.find(u=>u.id===attack.id))
        const launch=attack.windup+attack.charge
        const progress=clamp(attack.missed?1-(elapsed-attack.impact)/attack.reel:(elapsed-launch)/(attack.impact-launch),0,1)
        const dx=attack.contact[0]-start[0],dy=attack.contact[1]-start[1]
        const length=Math.hypot(dx,dy)
        if(progress>0 && length){
            ctx.moveTo(...start)
            const amplitude=Math.min(whipAmplitude,length*progress/4)*(1-progress**4)
            if(attack.missed || progress===1) ctx.lineTo(start[0]+dx*progress,start[1]+dy*progress)
            else for(let i=1;i<=whipSegments;i++){
                const t=i/whipSegments
                const wave=amplitude*Math.sin(Math.PI*t)*Math.sin(2*Math.PI*(whipWaves*t-progress))
                ctx.lineTo(start[0]+dx*t*progress-dy*wave/length,start[1]+dy*t*progress+dx*wave/length)
            }
        }
        if(board.reaction==null) redraw()
    }
    ctx.stroke()
    ctx.restore()
}
function slamScale(age,pose){
    const amount=age<pose.charge?(Math.max(0,age)/pose.charge)**2:
        1-easeOutBack((age-pose.charge)/pose.recover,pose.overshoot)
    return [1+(pose.wide-1)*amount,1+(pose.tall-1)*amount]
}
const exposedWedges=new Map(), exposedMarkers=new Map()
const exposedFade=200, exposedOpacity=.8, exposedHalfAngle=29
function exposedWedge(diameter,radiant){
    const key=diameter+":"+radiant
    if(exposedWedges.has(key)) return exposedWedges.get(key)
    const inner=diameter/2-3, outer=inner+11, center=Math.ceil(outer+14)
    const sprite=document.createElement("canvas")
    sprite.width=sprite.height=center*4
    const c=sprite.getContext("2d")
    c.scale(2,2)
    c.translate(center,center)
    c.fillStyle=radiant?"#ffda59f5":"#ff1820f5"
    const angle=exposedHalfAngle*rad
    c.beginPath()
    c.arc(0,0,outer,-angle,angle)
    c.arc(0,0,inner,angle,-angle,true)
    c.closePath()
    for(const blur of [7,2.5]){
        c.filter=`blur(${blur*2}px)`
        c.fill()
    }
    exposedWedges.set(key,sprite)
    return sprite
}
function exposedAlpha(marker,time){
    const delta=Math.max(0,time-marker.at)/exposedFade
    return clamp(marker.from+(marker.active?delta:-delta),0,1)
}
function syncExposed(next,previous,fresh){
    if(fresh) exposedMarkers.clear()
    const now=performance.now(), time=next.reaction!=null?reactionStart:now
    for(const id of exposedMarkers.keys()){
        if(!next.units.some(u=>u.id===id && u.hp>0) || hiddenTokens.has(id)) exposedMarkers.delete(id)
    }
    for(const u of next.units){
        if(!u.hp || hiddenTokens.has(u.id)) continue
        const sides=u.sides??[]
        if(!sides.length && !exposedMarkers.has(u.id)) continue
        const markers=exposedMarkers.get(u.id)??new Map()
        if(previous?.reaction!=null && next.reaction==null){
            for(const marker of markers.values()) marker.at+=now-reactionStart
        }
        for(const side of sides){
            if(!markers.has(side)) markers.set(side,{at:time,from:0,active:true})
            markers.get(side).radiant=!!u.radiantSides?.includes(side)
        }
        for(const [side,marker] of markers){
            const active=sides.includes(side)
            if(active!==marker.active){
                marker.from=exposedAlpha(marker,time)
                marker.at=time
                marker.active=active
            }
        }
        exposedMarkers.set(u.id,markers)
    }
}
function drawExposed(u,p,time){
    const markers=exposedMarkers.get(u.id)
    for(const [side,marker] of markers){
        const alpha=exposedAlpha(marker,board.reaction!=null?reactionStart:time)
        if(!marker.active && !alpha){
            markers.delete(side)
            continue
        }
        if(board.reaction==null && (!marker.active || alpha<1)) redraw()
        const sprite=exposedWedge(u.diameter,marker.radiant)
        const size=sprite.width/2
        ctx.save()
        ctx.translate(...p)
        ctx.rotate((30+60*side)*rad)
        ctx.globalAlpha=alpha*exposedOpacity
        ctx.drawImage(sprite,-size/2,-size/2,size,size)
        ctx.restore()
    }
    if(!markers.size) exposedMarkers.delete(u.id)
}
function drawUnitToken(u,p,portrait,radius,time,elapsed,shadow=false){
    const image=images.get(portrait)
    if(shadow && !image?.naturalWidth) return
    if(!shadow && exposedMarkers.has(u.id)) drawExposed(u,p,time)
    ctx.globalAlpha=shadow ? .6 : u.echo?(u.hp ? .68 : 0):u.hp && !u.burrow?1:.35
    if(!shadow && u.id===me?.id){
        ctx.strokeStyle="#8ce5cf"
        ctx.lineWidth=2
        circle(p,radius);ctx.stroke()
    }
    const motion=playerSteps.get(u.id)?.pose??(volley?.redMove?.id===u.id?volley.redPose:volley?.move?.id===u.id?volley.pose:null)
    const cheer=volley?.celebrationPoses?.[u.id]
    const squish=cheer?.[3]??motion?.[2]??proneScale(u,time)
    if(!shadow) visiblePoses.set(u.id,{p,portrait,radius,squish,alpha:ctx.globalAlpha})
    ctx.save()
    ctx.translate(...p)
    if(animation?.id===u.id && animation.key==="spinning_axe"){
        const a=animation, t=elapsed-a.windup
        const angle=t<0?-spinWindupAngle*(1-(-t/a.windup)**3):
            -spinWindupAngle+(360+spinWindupAngle)*easeOutBack(t/spinTime,1)
        ctx.rotate(angle*rad)
    }
    let lift=cheer?.[2]??motion?.[1]??1
    const jump=board.netJumps?.[u.id]
    if(jump) lift=Math.max(lift,netJumpScale(jump,time))
    ctx.scale(radius/20*lift,radius/20*squish*lift)
    if(sporeClouds.length){
        const slam=sporeClouds.findLast(c=>c.id===u.id && board.sporeEffects?.[c.kind]?.squash)
        if(slam){
            const age=((board.reaction!=null?reactionStart:time)-slam.at)/1000
            const pose=board.sporeEffects[slam.kind].squash
            if(age<pose.charge+pose.recover){
                ctx.scale(...slamScale(age,pose))
                redraw()
            }
        }
    }
    if(image?.naturalWidth) ctx.drawImage(shadow?silhouetteMask(image):image,-20,-20,40,40)
    else {
        ctx.fillStyle="#42546c";circle([0,0],18);ctx.fill()
        ctx.fillStyle="white";ctx.font="16px system-ui";ctx.textAlign="center";ctx.fillText(u.name[0],0,6)
    }
    ctx.restore()
    ctx.globalAlpha=1
}
function updateTremor(time){
    shakeX=shakeY=0
    const t=board.tremor
    if(!t) return
    const delta=board.reaction!=null?0:Math.max(0,time-tremorAt)/1000
    const age=t.elapsed+delta
    const fade=t.fading==null?0:(t.fading+delta)/t.fade
    if(fade>=1) return
    const strength=t.amplitude*Math.min(1,age/t.rise)*(1-fade*fade*(3-2*fade))
    const phase=2*Math.PI*age
    shakeX=strength*(.7*Math.sin(11*phase)+.3*Math.sin(17.3*phase))
    shakeY=strength*(.8*Math.sin(14.7*phase)+.2*Math.sin(8*phase))
    if(board.reaction==null) redraw()
}
let strainBorder=null
function strainView(){
    const radius=playerUnit.sightRadius
    const {value,max}=playerUnit.eyeStrain
    const stage=Math.floor(10*value/max)
    const now=performance.now()
    if(strainBorder?.actor!==playerUnit.id){
        strainBorder={actor:playerUnit.id,stage,level:stage,from:stage,start:now-healthDuration,
            target:radius,extent:radius,origin:radius,resized:now-healthDuration}
    }
    const border=strainBorder
    if(stage!==border.stage){
        border.from=border.level
        border.stage=stage
        border.start=now
    }
    const progress=(now-border.start)/healthDuration
    border.level=clamp(border.from+(stage-border.from)*easeOutBack(progress,healthOvershoot),0,10)
    if(radius!==border.target){
        border.origin=border.extent
        border.target=radius
        border.resized=now
    }
    const resize=(now-border.resized)/healthDuration
    border.extent=Math.max(0,border.origin+(radius-border.origin)*easeOutBack(resize,healthOvershoot))
    if(resize<1 || (progress<1 && radius)) redraw()
    return border
}
function strainLayer(x,y,radius,intensity,limit){
    const state=strainBorder
    const layer=state.layer??=document.createElement("canvas")
    const ox=view.x+shakeX,oy=view.y+shakeY
    const reset=layer.width!==ctx.canvas.width || layer.height!==ctx.canvas.height
    if(reset){
        layer.width=ctx.canvas.width
        layer.height=ctx.canvas.height
    }
    const moved=reset || state.ox!==ox || state.oy!==oy || state.zoom!==view.z || state.dpr!==dpr
    if(!moved && state.limit===limit && state.radius===radius && (!radius || (state.x===x && state.y===y && state.intensity===intensity))) return layer
    const paint=layer.getContext("2d")
    paint.setTransform(dpr,0,0,dpr,0,0)
    if(moved || state.radius){
        paint.save()
        if(!moved){
            const pad=state.radius+2
            paint.beginPath()
            paint.rect(state.x-pad,state.y-pad,2*pad,2*pad)
            paint.clip()
        }
        paint.fillStyle="black"
        paint.fillRect(0,0,width,height)
        blindGrid??=buildBlindGrid()
        paint.drawImage(blindGrid,ox,oy,blindGrid.width*view.z/treeResolution,blindGrid.height*view.z/treeResolution)
        paint.restore()
    }
    if(limit>0){
        paint.beginPath()
        paint.arc(x,y,limit,0,Math.PI*2)
        paint.globalCompositeOperation="destination-out"
        paint.fillStyle="black"
        paint.fill()
        paint.globalCompositeOperation="source-over"
    }
    if(radius>0){
        const ring=state.ring??=document.createElement("canvas")
        if(state.ringIntensity!==intensity){
            state.ringIntensity=intensity
            ring.width=ring.height=512
            const brush=ring.getContext("2d")
            const gradient=brush.createRadialGradient(256,256,256*(.88-.8*intensity),256,256,256)
            for(let i=0;i<=12;i++){
                const t=i/12,red=t*t*(3-2*t)*intensity*220/255
                const tint=.2*(1-red),alpha=tint+red
                gradient.addColorStop(t,"rgba("+[(255*tint+220*red)/alpha,8*tint/alpha,(16*tint+8*red)/alpha,alpha].join(",")+")")
            }
            brush.fillStyle=gradient
            brush.beginPath()
            brush.arc(256,256,256,0,Math.PI*2)
            brush.fill()
        }
        paint.save()
        paint.translate(ox,oy)
        paint.scale(view.z,view.z)
        paint.clip(world)
        paint.setTransform(dpr,0,0,dpr,0,0)
        paint.drawImage(ring,x-radius,y-radius,2*radius,2*radius)
        paint.restore()
    }
    Object.assign(state,{x,y,radius,limit,intensity,ox,oy,zoom:view.z,dpr})
    return layer
}
function drawEyeStrain(bounds,time,elapsed,ownGuides,windup){
    const index=board.units.findIndex(u=>u.id===playerUnit.id)
    if(index<0) return
    const [x,y]=screen(bounds[index])
    const {extent,level}=strainView()
    const radius=extent*view.z
    const limit=Math.min(extent,playerUnit.sightRadius)*view.z
    const intensity=level/10
    const far=Math.hypot(Math.max(x,width-x),Math.max(y,height-y))
    const clipped=limit<far
    ctx.save()
    if(!clipped && (radius*(.88-.8*intensity)>=far || !intensity)){
        ctx.fillStyle="#ff081033"
        ctx.fill(world)
    }else{
        ctx.setTransform(1,0,0,1,0,0)
        ctx.drawImage(strainLayer(x,y,radius,intensity,limit),0,0)
    }
    ctx.restore()
    if(ownGuides && target){
        ctx.save()
        ctx.lineWidth=1
        drawAimRange(time,aimOption(),aimedAbility()==="piercing_gaze")
        drawMoveMarkers()
        drawAimPoints()
        ctx.restore()
    }
    if(windup) drawWindup(...windup)
    if(clipped){
        if(blindSounds.length) drawMovementSounds(time,blindSounds)
        const pose=visiblePoses.get(playerUnit.id)
        if(pose && limit<Math.SQRT2*bounds[index][2]*view.z){
            drawUnitToken(board.units[index],pose.p,pose.portrait,pose.radius,time,elapsed)
        }
        floaters.save()
        floaters.beginPath()
        floaters.arc(x*dpr,y*dpr,limit*dpr,0,Math.PI*2)
        floaters.clip()
        for(const bound of bounds){
            if(!radius || distance(bounds[index],bound)>playerUnit.sightRadius) bound[2]=0
        }
    }
    return clipped
}

function drawAimRange(time,attack,aimingGaze){
    if(aimingServe() || target==="return_target"){
        const {targets,colors,duration,overshoot}=board.servePreview
        const elapsed=(time-aimStarted)/1000
        let moving=false
        for(const [x,y,difficulty,delay] of target==="return_target"?board.returnTiles:targets[me.volleyballTeam]){
            const progress=(elapsed-delay)/duration
            if(progress<1) moving=true
            const scale=easeOutBack(progress,overshoot)
            if(scale<=0) continue
            ctx.fillStyle="rgba("+colors[difficulty].join(",")+",0.75)"
            ctx.fill(hex(x,y,.8*scale))
        }
        if(moving) redraw()
        return
    }
    if(target==="disperse_thorn_whip"){
        const progress=(time-aimStarted)/overlayDuration
        if(progress<1) redraw()
        ctx.fillStyle="#e74c3ca5"
        for(const unit of board.units){
            const holder=board.units.find(u=>u.id===unit.restrainedBy)
            if(!hiddenTokens.has(unit.id) && unit.hp && holder?.hp && (holder===me || holder.summoner===me.id)){
                circle(pos(unit),(unit.diameter/2+6)*easeOutBack(progress,overlayOvershoot))
                ctx.fill()
            }
        }
    }else if(target==="fissure" && aimPointer && attack){
        const progress=(time-aimStarted)/overlayDuration
        if(progress<1) redraw()
        const p=pos(me), at=point(aimPointer)
        drawFissure(p,[at[0]-p[0],at[1]-p[1]],attack.bands[0][1],easeOutBack(progress,overlayOvershoot))
    }else if(!aimingGaze && attack?.bands?.length){
        ctx.save()
        ctx.clip(world)
        const progress=(time-aimStarted)/overlayDuration
        const scale=easeOutBack(progress,overlayOvershoot)
        if(progress<1) redraw()
        const [x,y]=pos(me)
        if(areaRadii[aimedAbility()]) drawBloomAim(time,[x,y],attack.bands[0][1],scale)
        else for(const [lo,hi,kind] of attack.bands){
            circle([x,y],hi*scale)
            if(lo) {ctx.moveTo(x+lo*scale,y);ctx.arc(x,y,lo*scale,0,2*Math.PI)}
            ctx.fillStyle=kind?"#9b2d2396":"#e74c3ca5"
            ctx.fill("evenodd")
        }
        ctx.restore()
    }
}
const moveMarkerCache=new WeakMap()
function fillMoveMarkers(markers){
    for(const [color,path] of markers){
        ctx.fillStyle=color
        ctx.fill(path)
    }
}
function drawMoveMarkers(giganticCells){
    if(target!=="move" && !aimingLeap() && target!=="scoot") return
    if(target==="scoot"){
        if(!me.scootCells) return
        ctx.save()
        ctx.strokeStyle="#8ce5cf"
        ctx.lineWidth=3
        for(const id of me.scootWall){
            const u=board.units[id]
            ctx.stroke(hex(u.x,u.y))
        }
        ctx.restore()
    }
    const key=target==="scoot"?me.scootCells:aimingLeap()?me.diveCells:me
    const cached=moveMarkerCache.get(key)
    if(cached && cached.layered===!!giganticCells){
        fillMoveMarkers(cached.markers)
        return cached.foregroundMarkers
    }
    const cells=target==="scoot"?me.scootCells:aimingLeap() ? me.diveCells : me.moveCells ? me.moveCells.flat() : me.moves
    const normal=me.moveUsesKi?"#ffd700be":"#2ecc71be"
    const markers=new Map()
    let foregroundMarkers
    for(const cell of cells){
        const layer=giganticCells?.has(cell.join(",")) ? (foregroundMarkers??=new Map()) : markers
        const color=me.fearCells?.some(([x,y])=>x===cell[0] && y===cell[1])?"#a855f7be":normal
        if(!layer.has(color)) layer.set(color,new Path2D())
        layer.get(color).addPath(hex(...cell,.8))
    }
    moveMarkerCache.set(key,{layered:!!giganticCells,markers,foregroundMarkers})
    fillMoveMarkers(markers)
    return foregroundMarkers
}
function drawAimPoints(){
    aimPoints.forEach((point,i)=>{
        ctx.strokeStyle="#8ce5cf";ctx.lineWidth=2
        circle(point,18-i*3);ctx.stroke()
    })
}
function drawReactionTimer(time){
    const id=board.shotClock?.id??board.reaction
    if(id==null || board.redirect || hiddenTokens.has(id)) return
    const reactor=board.units.find(u=>u.id===id)
    if(!reactor) return
    const [x,y]=pos(reactor)
    const started=board.shotClock?volley.offset+board.shotClock.started*1000:countdownStart
    const duration=board.shotClock?.duration??board.reactionTime
    const remaining=clamp(duration-(time-started)/1000,0,duration)
    const frac=remaining/duration
    const aiming=!board.shotClock && reactor.id===me?.id && !!target
    const compact=!!board.shotClock || (!aiming && (reactor.id!==me?.id || !reactionWheelOpen()))
    const touch=mobile(), gap=touch?10:8
    const outer=wheelRadius()+gap
    let radius, thickness, size
    if(compact){
        radius=reactor.diameter/2+4
        thickness=touch?4:3
        size=touch?16:13
    }else{
        radius=outer*easeOutBack((time-countdownStart)/350,1.8)
        if(aiming){
            const start=outer*easeOutBack((aimStarted-countdownStart)/350,1.8)
            radius=start+(20+gap-start)*easeOutBack((time-aimStarted)/350,1.8)
        }
        thickness=touch?9:6
        size=touch?26:20
    }
    ctx.save()
    ctx.translate(x,y)
    if(!compact) ctx.scale(1/view.z,1/view.z)
    if(radius>1 && frac>0){
        ctx.strokeStyle=`rgba(${Math.round(231-185*frac)},${Math.round(76+128*frac)},${Math.round(60+53*frac)},0.9)`
        ctx.lineWidth=thickness
        ctx.beginPath()
        ctx.arc(0,0,radius,-Math.PI/2,-Math.PI/2+Math.PI*2*frac)
        ctx.stroke()
    }
    if(!aiming){
        ctx.font=size+"px system-ui"
        ctx.textAlign="center"
        ctx.textBaseline="middle"
        ctx.lineWidth=2
        ctx.strokeStyle="black"
        ctx.fillStyle="white"
        ctx.strokeText(remaining.toFixed(1),0,0)
        ctx.fillText(remaining.toFixed(1),0,0)
    }
    ctx.restore()
    if(remaining>0) redraw()
}
function drawWindup(start,end,boltPath,progress){
    if(boltPath){
        const head=progress*(boltPath.length-1)
        if(head<=0) return
        ctx.lineWidth=14
        ctx.strokeStyle='rgba(231,76,60,'+Math.floor(90+85*progress)/255+')'
        ctx.beginPath()
        ctx.moveTo(...boltPath[0])
        for(let i=1;i<head;i++) ctx.lineTo(...boltPath[i])
        ctx.lineTo(...boltPoint(boltPath,head))
        ctx.stroke()
        return
    }
    ctx.lineWidth=12
    ctx.strokeStyle="#e74c3caa"
    ctx.beginPath();ctx.moveTo(...start);ctx.lineTo(...end);ctx.stroke()
}
let volley=null
const playerSteps=new Map()
function syncPlayerSteps(next,fresh,time){
    if(fresh || next.setFade) playerSteps.clear()
    if(next.setFade) return
    for(const [id,move] of playerSteps){
        if(move.diveContact && volley && next.ball && volleyTime(time)<move.started+move.duration) continue
        if(!next.playerMoves?.some(m=>m.id===id)) playerSteps.delete(id)
    }
    for(const move of next.playerMoves??[]){
        if(!move.bump && next.grapples?.some(g=>g.id===move.id && g.kind==="drag")){
            playerSteps.delete(move.id)
            continue
        }
        const elapsed=Math.max(0,next.moveClock-move.started)
        playerSteps.set(move.id,{...move,at:time-elapsed*1000})
    }
}
function updatePlayerSteps(time,gameNow){
    for(const [id,move] of playerSteps){
        const now=volley?gameNow:board.reaction!=null?board.moveClock:move.started+(time-move.at)/1000
        if(now>=move.started+move.duration){
            playerSteps.delete(id)
            continue
        }
        move.pose=volleyMovePose(move,move.bump,now,board.moveEase)
        if(board.reaction==null) redraw()
    }
}
function playSqueak(clip){
    new Audio("audio/volleyball/squeak-"+clip+".wav").play().catch(()=>{})
}
function syncVolleyball(next,previous,fresh,time){
    if(!next.volleyball){
        volley=null
        return
    }
    const ball=next.ball??next.serveDribble??null
    const clock=next.ballClock??0
    const sent=next.volleySent??clock
    if(fresh || !volley){
        volley={at:time-clock*1000,offset:time-sent*1000}
        if(next.ball?.hitAt<=clock) volley.lastBallHit=next.ball.hitAt
    }else{
        const newBall=ball && ball.started!==(previous.ball??previous.serveDribble)?.started
        const newMove=next.volleyMove && next.volleyMove.started!==previous.volleyMove?.started
        const newRedMove=next.redMove && next.redMove.started!==previous.redMove?.started
        for(const [kind,[at,clip]] of Object.entries(next.courtSounds??{})){
            if(previous.courtSounds?.[kind]?.[0]!==at) new Audio(clip).play().catch(()=>{})
        }
        if(next.landing && next.landing[0]!==previous.landing?.[0]){
            new Audio(next.landing[1]).play().catch(()=>{})
        }
        if(newBall && ball.squeak) playSqueak(ball.squeak)
        if(newRedMove && next.redMove.squeak) playSqueak(next.redMove.squeak)
        for(const move of next.playerMoves??[]){
            if(move.squeak && !previous.playerMoves?.some(old=>old.id===move.id && old.started===move.started)){
                if(move.started>clock) setTimeout(()=>playSqueak(move.squeak),(move.started-clock)*1000)
                else playSqueak(move.squeak)
            }
        }
        const resumed=previous.reaction!=null && next.reaction==null
        const stepped=next.ball?.stepStarted!=null && next.ball.stepStarted!==previous.ball?.stepStarted
        if(next.volleySent!=null && next.volleySent!==previous.volleySent){
            volley.offset=Math.min(volley.offset,time-sent*1000)
        }
        if(stepped && ball.glide && !newBall) volley.previousStep=previous.ball
        if(newBall || resumed || (!ball?.glide && (newMove || newRedMove || stepped))){
            const start=newBall?ball.started:newMove?next.volleyMove.started:newRedMove?next.redMove.started:stepped?next.ball.stepStarted:previous.ballClock
            const delay=next.volleySent==null?0:clamp((time-volley.offset)/1000-sent,0,.12)
            const playback=Math.max(start,clock+delay-.12)
            volley.at=time-playback*1000
        }
    }
    if(ball?.dribbles && volley.dribbleAt!==(ball.impactAt??ball.started)){
        volley.dribbleAt=ball.impactAt??ball.started
        volley.dribbles=ball.dribbles.filter(([at])=>!fresh || at>clock).map(([at,clip,volume])=>{
            const audio=new Audio(clip)
            audio.volume=volume
            return {at,audio}
        })
    }
    if(next.setFade) volley.fadeAt=time
    const celebration=next.setFade?.celebration??next.ball?.celebration
    if(celebration && volley.celebrationAt!==celebration.started){
        volley.celebrationAt=celebration.started
        volley.cheers=celebration.sounds.filter(([at])=>!fresh || celebration.started+at>clock).map(([at,clip,volume])=>{
            const audio=new Audio(clip)
            audio.volume=volume
            return {at,audio}
        })
    }
    if(!celebration) volley.celebrationPoses=null
    if(next.redMove) volley.redMove=next.redMove
    if(next.volleyMove && !next.playerMoves){
        volley.move=next.volleyMove
        volley.bump=next.bump
    }
    if(ball || volley.ball?.impactAt==null) volley.ball=ball
}
function volleyTime(time){
    const now=(time-volley.at)/1000
    return board.reaction!=null?Math.min(now,board.ballClock):now
}
function netJumpScale(jump,time){
    const [start,drop,hitter,lead]=jump
    const {netRise,netFall,netScale}=board.servePreview.launch
    const now=volleyTime(time)
    if(now<start){
        redraw()
        return 1
    }
    if(now>=drop+netFall) return 1
    const paused=board.reaction===hitter?Math.max(0,(time-volley.at)/1000-board.ballClock):lead
    const rise=Math.min(1,(now-start+paused)/netRise)
    const fall=Math.max(0,(now-drop)/netFall)
    if(rise<1 || board.reaction==null) redraw()
    return 1+(netScale-1)*(1-(1-rise)**2)*(1-fall**2)
}
function volleyMovePose(move,bump,now,ease){
    const elapsed=now-move.started
    if(move.slide && elapsed>move.receiveTime){
        const t=clamp((elapsed-move.receiveTime)/(move.duration-move.receiveTime),0,1)
        const p=move.destination.map((v,i)=>v+(move.slide[i]-v)*t*(2-t))
        return [p,1,board.servePreview.proneHeight]
    }
    const t=clamp(elapsed/(move.receiveTime??move.duration),0,1)
    let reach,squish
    if(move.diveContact){
        const contact=move.diveContact
        reach=t*(1+.4*(1-t))
        squish=1-(1-board.servePreview.proneHeight)*Math.min(1,t/contact)**2
    }else if(bump){
        reach=bump.reach*(t<bump.contact?(t/bump.contact)**2:1-easeOutBack((t-bump.contact)/(1-bump.contact),bump.overshoot))
    }else{
        reach=move.hover?t*t*(3-2*t):1-(1-t)**ease
    }
    const p=move.origin.map((v,i)=>v+(move.destination[i]-v)*reach)
    return [p,1+move.lift*Math.sin(Math.PI*t),squish]
}
function serveRecoilPose(ball,now,launch){
    const {origin,end,down}=ball.smack
    const p=clamp((now-ball.impactAt)/launch.recoil,0,1)
    const peak=launch.recoilPeak
    const reach=down?easeOutBack(p,launch.recoilOvershoot):
        p<peak?1-(1-p/peak)**3:1-easeOutBack((p-peak)/(1-peak),launch.recoilOvershoot)
    return origin.map((v,i)=>v+(end[i]-v)*reach)
}
function servePosition(p,time){
    const {launch:a}=board.servePreview
    const ball=board.ball
    const age=volleyTime(time)-ball.started
    if(ball.centerTime!=null){
        const center=ball.centerTime
        const duration=ball.kind==="set" || ball.kind==="overpass"?a.rise:a.flight
        if(age<=0 || age>=duration) return p
        const delta=ball.origin.map((v,i)=>v-ball.start[i])
        const progress=(age-center)/(duration-center)
        const offset=age<center ? -a.pull*.45*Math.sin(Math.PI*age/center) :
            progress<.3 ? a.travel*Math.sin(Math.PI*.5*progress/.3) :
            a.travel*(1-easeOutBack((progress-.3)/.7,a.overshoot))
        const scale=offset/Math.max(Math.hypot(...delta),a.travel*2)
        return p.map((v,i)=>v+delta[i]*scale)
    }
    if(ball.runFrom){
        if(age>=ball.strike+a.retract) return p
        const plant=ball.strike-a.charge
        const run=clamp((age-a.jumpRun)/(ball.strike-a.jumpRun),0,1)
        const offset=age<ball.strike ? a.travel*Math.max(0,(age-plant)/a.charge)**2 :
            a.travel*(1-easeOutBack((age-ball.strike)/a.retract,a.overshoot))
        return ball.runFrom.map((v,i)=>v+(ball.start[i]-v)*run**2+ball.direction[i]*offset)
    }
    const delay=ball.swingDelay??(ball.tossDelay?0:a.delay)
    const t=age-delay-a.windup
    if(t<=-a.windup || t>=a.charge+a.retract) return p
    const offset=t<0 ? -a.pull*(1-(-t/a.windup)**3) :
        t<a.charge ? -a.pull+(a.travel+a.pull)*(t/a.charge)**2 :
        a.travel*(1-easeOutBack((t-a.charge)/a.retract,a.overshoot))
    return p.map((v,i)=>v+board.ball.direction[i]*offset)
}
function drawVolleyball(time){
    let ball=volley?.ball
    if(!ball) return
    const {image,size,launch,frames=48}=board.servePreview
    const now=volleyTime(time)
    if(ball.glide && now<ball.stepStarted && volley.previousStep?.started===ball.started) ball=volley.previousStep
    if(ball.hitAt!=null && now>=ball.hitAt && volley.lastBallHit!==ball.hitAt){
        volley.lastBallHit=ball.hitAt
        new Audio(ball.hitSound).play().catch(()=>{})
    }
    while(volley.dribbles?.length && volley.dribbleAt===(ball.impactAt??ball.started) && now>=volley.dribbles[0].at){
        const {at,audio}=volley.dribbles.shift()
        if(now-at<.1) audio.play().catch(()=>{})
    }
    if(ball.impactAt!=null && now>=ball.impactAt+(ball.aftermath??(launch.netGrow+launch.netShrink))){
        volley.ball=null
        return
    }
    const sprite=images.get(image)
    if(!sprite?.naturalWidth) return
    const {x,y,scale,spin,stretch}=volleyballPose(ball,now,board.servePreview)
    const diameter=size*scale
    ctx.save()
    ctx.translate(x,y)
    let rotation=spin
    if(stretch>1){
        const angle=Math.atan2(ball.direction[1],ball.direction[0])
        ctx.rotate(angle)
        ctx.scale(stretch,1/Math.sqrt(stretch))
        rotation-=Math.round(angle*frames/(2*Math.PI))
    }
    ctx.rotate(rotation*2*Math.PI/frames)
    ctx.drawImage(silhouetteMask(sprite),-diameter/2,-diameter/2,diameter,diameter)
    ctx.restore()
    const count=board.redAI && board.blueAI ? 0 : volleyballCount(ball,now)
    if(count && scale>0){
        const color=board.servePreview.colors[count>=4?0:count>=2?1:2]
        ctx.save()
        ctx.translate(x,y)
        ctx.scale(Math.min(1,scale),Math.min(1,scale))
        ctx.font="17px system-ui"
        ctx.textAlign="center"
        ctx.textBaseline="middle"
        ctx.lineJoin="round"
        ctx.lineWidth=4
        ctx.strokeStyle="#10141d"
        ctx.fillStyle="rgb("+color.join(",")+")"
        ctx.strokeText(String(count),0,0)
        ctx.fillText(String(count),0,0)
        ctx.restore()
    }
    if(board.reaction==null) redraw()
}
function volleyballCount(ball,now){
    if(ball.roll==null || (ball.impactAt!=null && now>=ball.impactAt)) return 0
    const moving=ball.stepStarted!=null && now<ball.stepStarted+ball.duration
    return ball.momentum-ball.steps+Number(moving)
}
function volleyballPose(ball,now,{ease,launch,frames=48}){
    if(ball.kind==="dribble"){
        const [x,y,spin,scale]=celebrationPose(ball.track,now-ball.started)
        return {x,y,spin:Math.round(spin)%frames,scale,stretch:1}
    }
    const progress=ball.stepStarted==null?1:clamp((now-ball.stepStarted)/ball.duration,0,1)
    const toss=ball.kind==="overpass" || ball.kind==="set"
    const lob=toss || ball.kind==="serve_sky"
    const returning=ball.kind==="block" || ball.kind==="dump" || ball.kind==="quickset" || toss
    const age=Math.max(0,now-ball.started-(ball.tossDelay??0))
    const contact=returning?(ball.centerTime??0):ball.runFrom?launch.jumpContact:launch.contact
    const duration=(lob?launch.rise:launch.flight)-(ball.centerTime??0)
    const flight=toss && !contact?1:clamp((age-contact)/duration,0,1)
    let travel=1-(1-flight)**ease
    let steps=ball.steps
    if(ball.glide){
        const [release,pace,lead]=ball.glide
        travel=clamp((age-contact)/(release-contact),0,1)
        let end=ball.started+release
        if(ball.stepStarted!=null){
            end=ball.stepStarted+ball.duration
            steps-=(1-lead)*(1-progress)
        }
        const delay=Math.max(0,now-end)
        steps=Math.min(ball.momentum,steps+delay/(pace+2*delay))
    }else{
        steps-=lob?1-progress*progress*(3-2*progress):(1-progress)**ease
    }
    const fraction=steps/ball.momentum
    const impact=ball.impactAt!=null && now>=ball.impactAt
    let [x,y]=impact ? (ball.netPoint??ball.destination) : ball.origin.map((v,i)=>travel<1 ? v+(ball.start[i]-v)*(1-travel) : v+(ball.destination[i]-v)*fraction)
    if(ball.missSwerve!=null && !impact){
        const p=clamp((age-contact)/(ball.impactAt-ball.started-contact),0,1)
        if(ball.floatBreak!=null){
            const turn=Math.max(0,(p-ball.floatBreak)/(1-ball.floatBreak))
            const travel=p+.22*p*(1-p)
            x=ball.start[0]+(ball.origin[0]-ball.start[0])*travel
            y=ball.start[1]+(ball.origin[1]-ball.start[1])*travel+ball.missSwerve*turn**2*(2-turn)
        }else{
            const drift=ball.missSwerve*Math.sin(Math.PI*p)*Math.sin(2*Math.PI*p)
            x=ball.start[0]+(ball.destination[0]-ball.start[0])*p-ball.direction[1]*drift
            y=ball.start[1]+(ball.destination[1]-ball.start[1])*p+ball.direction[0]*drift
        }
    }else if(ball.swerve && travel>=1 && !impact){
        const [previous,current]=ball.swerve
        const blend=progress*progress*(3-2*progress)
        const offset=previous+(current-previous)*blend
        x-=ball.direction[1]*offset
        y+=ball.direction[0]*offset
    }
    let scale=returning?1:easeOutBack(age/launch.pop,launch.overshoot)
    if(ball.heldScale!=null) scale=ball.heldScale+(1-ball.heldScale)*scale
    if(ball.arc && age>=contact && !impact){
        const [peak,apex,clear,end]=ball.arc
        const distance=ball.missSwerve!=null ? clamp((age-contact)/(ball.impactAt-ball.started-contact),0,1) : travel+fraction*ball.momentum
        const span=distance<apex?apex:end-apex
        const arc=1-((distance-apex)/span)**2
        const fall=Math.max(0,(distance-clear)/(end-clear))
        scale=1+(peak-1)*arc-(1-launch.floorScale)*fall**2
    }
    if(ball.kind==="serve_normal" && !ball.tossDelay && !impact){
        const p=ball.roll!=null?(travel+fraction*ball.momentum)/(ball.momentum+1):travel
        const arc=4*p*(1-p)
        y-=launch.normalLift*arc
    }
    if(ball.pickup && age<contact && !impact){
        const p=age/contact
        const reach=p*p*(3-2*p)
        x=ball.pickup[0]+(ball.start[0]-ball.pickup[0])*reach
        y=ball.pickup[1]+(ball.start[1]-ball.pickup[1])*reach
        scale=1+(ball.pickupScale-1)*(1-reach)+p*(1-p)
    }
    if(ball.runFrom && age<contact && !impact){
        const p=age/contact
        const reach=1-(1-Math.min(1,age/launch.jumpToss))**ease
        x=ball.runFrom[0]+(ball.start[0]-ball.runFrom[0])*reach
        y=ball.runFrom[1]+(ball.start[1]-ball.runFrom[1])*reach
        scale*=1+p*(1-p)
    }
    if(ball.smack && age>=contact && !impact){
        const p=Math.min(1,(age-contact)/(ball.impactAt-ball.started-contact))
        x=ball.start[0]+(ball.destination[0]-ball.start[0])*p
        y=ball.start[1]+(ball.destination[1]-ball.start[1])*p
        scale=1+.36*p*(1-p)
    }
    let spin=Math.floor(age*frames/ball.spin)%frames
    let stretch=1
    if(impact && ball.rollTo){
        const elapsed=now-ball.impactAt
        const carry=ball.dropCarry
        let distance,height=0
        if(elapsed<ball.dropFlight){
            const p=elapsed/ball.dropFlight
            distance=carry*p
            height=1-p*p
            if(ball.dropKind==="weak" || ball.smack) height+=2.4*p*(1-p)
        }else{
            let t=elapsed-ball.dropFlight
            const p=Math.min(1,t/(ball.aftermath-ball.dropFlight))
            distance=carry+(1-carry)*p*(2-p)
            for(const hop of ball.hops){
                if(t<hop){
                    height=ball.rebound*t*(hop-t)/launch.drop**2
                    break
                }
                t-=hop
            }
        }
        const offset=ball.dropFlight?launch.floorOffset:0
        x+=(ball.rollTo[0]-x)*distance
        y+=(ball.rollTo[1]-y-offset)*distance+offset-launch.floorOffset*height
        spin=(Math.floor(((age-elapsed)/ball.spin+ball.rollSpin*distance)*frames)%frames+frames)%frames
        scale=launch.floorScale+(1-launch.floorScale)*height
    }else if(impact){
        const t=now-ball.impactAt
        const p=clamp((t-launch.netGrow)/launch.netShrink,0,1)
        const base=ball.arc?launch.floorScale:1
        scale=t<launch.netGrow ? base+(launch.netPeak-base)*(1-(1-t/launch.netGrow)**2) : launch.netPeak*(1-p*p*(3-2*p))
    }
    if((!ball.rollTo || ball.dropKind==="floor" || ball.dropKind==="net") && (ball.kind==="serve_jump" || ball.kind==="spike" || ball.kind==="quickset") && !ball.tossDelay){
        const start=ball.started+contact
        if(now>start && !impact){
            const p=Math.min(.25,(now-start)/Math.min(launch.flight,(ball.impactAt??Infinity)-start))
            const strength=ball.arc?clamp((scale-launch.floorScale)/(1-launch.floorScale),0,1):1
            stretch=1+launch.stretch*(256/27)*p*(1-p)**3*strength
        }
    }
    return {x,y,spin,scale,stretch}
}
function celebrationPose(track,age){
    let previous=track[0]
    for(let i=1;i<track.length;i++){
        const frame=track[i]
        if(age<frame[0]){
            const p=Math.max(0,(age-previous[0])/(frame[0]-previous[0]))
            return previous.slice(1).map((v,j)=>v+(frame[j+1]-v)*p)
        }
        previous=frame
    }
    return previous.slice(1)
}
function updateCelebration(celebration,now){
    const age=now-celebration.started
    if(age<0) return
    volley.celebrationPoses={}
    for(const id in celebration.tracks) volley.celebrationPoses[id]=celebrationPose(celebration.tracks[id],age)
    while(volley.cheers.length && volley.cheers[0].at<=age){
        const {at,audio}=volley.cheers.shift()
        if(age-at<.12) audio.play().catch(()=>{})
    }
}
function drawSetFade(time){
    const overlay=$("setFade")
    const transition=board.setFade
    overlay.hidden=!transition
    if(!transition) return
    const {started,fade,hold,ready}=transition
    const elapsed=board.ballClock-started+Math.max(0,(time-volley.fadeAt)/1000)
    if(transition.celebration) updateCelebration(transition.celebration,started+elapsed)
    const progress=clamp((ready?2*fade+hold-elapsed:elapsed)/fade,0,1)
    overlay.style.opacity=progress*progress*(3-2*progress)
    if(ready?progress>0:progress<1) redraw()
}
function draw(time){
    frame=0
    if(board?.setFade) drawSetFade(time)
    clearTimeout(effectTimer)
    effectDelay=Infinity
    if(floatersDirty){
        floaters.clearRect(0,0,floaters.canvas.width,floaters.canvas.height)
        floatersDirty=false
    }
    if(!world || !board) return
    ctx.setTransform(dpr,0,0,dpr,0,0)
    if(board.rowSpans){
        ctx.fillStyle="black"
        ctx.fillRect(0,0,width,height)
    }else ctx.clearRect(0,0,width,height)
    updateTremor(time)
    ctx.translate(view.x+shakeX,view.y+shakeY)
    ctx.scale(view.z,view.z)
    const sight=playerUnit?.sightRadius
    const cropSight=sight!=null && 2*sight*view.z<Math.min(width,height) &&
        (!sight || (animation?.id!==playerUnit.id && !playerSteps.has(playerUnit.id) && !formAnimations.has(playerUnit.id) && !grappleAnimations.has(playerUnit.id)))
    if(cropSight){
        const [x,y]=pos(playerUnit), pad=sight ? sight+12 : 0
        ctx.save()
        ctx.beginPath()
        ctx.rect(x-pad,y-pad,2*pad,2*pad)
        ctx.clip()
    }
    if(growth.size) updateGrowth(board.reaction!=null?reactionStart:time)
    if(!groundLayer) groundLayer=buildGroundLayer()
    ctx.drawImage(groundLayer,0,0,groundLayer.width/treeResolution,groundLayer.height/treeResolution)
    for(const {kind,cell,scale,decayFrom} of growth.values()){
        if(!terrainKinds.includes(kind)) continue
        if(decayFrom==="mushroom" && scale<1){
            const image=images.get("battlemap/mushroom.png")
            const [x,y]=center(...cell)
            if(image?.naturalWidth) ctx.drawImage(image,x-20,y-20,40,40)
        }
        if(scale>0) paintGrowingTile(ctx,cell,scale,kind)
    }
    ctx.lineWidth=1
    const attack=aimOption()
    const aimingGaze=!!attack && aimedAbility()==="piercing_gaze"
    updateGazeHighlight(time,aimingGaze)
    const ownGuides=sight!=null && me===playerUnit && target!=="disperse_thorn_whip"
    if(!ownGuides) drawAimRange(time,attack,aimingGaze)
    let windup=null
    const giganticCells=new Set()
    for(const u of board.units){
        if(u.hp && u.gigantic && !hiddenTokens.has(u.id)){
            for(const cell of u.cells) giganticCells.add(cell.join(","))
        }
    }
    const foregroundMarkers=ownGuides?null:drawMoveMarkers(giganticCells)
    const elapsed=board.attack?.pausedAt??(animation?((board.reaction!=null?reactionStart:time)-animation.at)/1000:0)
    const tokenBounds=[]
    const silhouettes=[]
    const gigantic=[]
    const hovering=[]
    const biters=[]
    const burstEffects=[]
    const labels=[]
    const hitTime=board.reaction!=null?reactionStart:time
    const gameNow=volley?volleyTime(time):0
    if(board.ball?.celebration) updateCelebration(board.ball.celebration,gameNow)
    updatePlayerSteps(time,gameNow)
    if(volley && board.reaction!=null && gameNow<board.ballClock) redraw()
    if(volley?.redMove && gameNow>=volley.redMove.started+volley.redMove.duration) volley.redMove=null
    if(volley?.redMove){
        volley.redPose=volleyMovePose(volley.redMove,null,gameNow,board.servePreview.ease)
        if(board.reaction==null) redraw()
    }
    if(volley?.move && gameNow>=volley.move.started+volley.move.duration) volley.move=null
    if(volley?.move){
        volley.pose=volleyMovePose(volley.move,volley.bump,gameNow,board.servePreview.ease)
        if(board.reaction==null) redraw()
    }
    for(const u of board.units){
        let p=playerSteps.get(u.id)?.pose?.[0]??(volley?.redMove?.id===u.id?volley.redPose[0]:volley?.move?.id===u.id?volley.pose[0]:pos(u))
        if(volley?.celebrationPoses?.[u.id]) p=volley.celebrationPoses[u.id].slice(0,2)
        if(board.ball?.server===u.id && !board.ball.steps && (board.ball.centerTime!=null || board.ball.kind.startsWith("serve_") || board.ball.kind==="spike")) p=servePosition(p,time)
        if(board.ball?.smack?.id===u.id && gameNow>=board.ball.impactAt) p=serveRecoilPose(board.ball,gameNow,board.servePreview.launch)
        let leavingGiant=false
        const shadow=hiddenTokens.has(u.id) && u.hp>0 && !u.exploded && (board.attack?.id===u.id || whipCaster(u))
        if(hiddenTokens.has(u.id) && !shadow){
            const pose=concealing.get(u.id)
            if(pose){
                const progress=clamp((time-pose.at)/mushroomHideTime,0,1)
                if(progress>=1) concealing.delete(u.id)
                else{
                    const image=images.get(pose.portrait)
                    const [x,y]=pose.p, r=pose.radius, h=r*pose.squish
                    ctx.save()
                    ctx.globalAlpha=pose.alpha*(1-progress)
                    if(image?.naturalWidth) ctx.drawImage(image,x-r,y-h,2*r,2*h)
                    ctx.restore()
                    redraw()
                }
            }
            tokenBounds.push([...p,0])
            continue
        }
        if(animation?.id===u.id){
            const a=animation
            if(a.destination && elapsed<a.duration){
                const t=Math.max(0,elapsed/a.duration)
                const reach=a.reach*(t<a.contact ? (t/a.contact)**2 :
                    1-easeOutBack((t-a.contact)/(1-a.contact),a.overshoot))
                p=p.map((v,i)=>v+(a.destination[i]-v)*reach)
                redraw()
            } else if(a.from && elapsed<(u.hoverTime??.3)) {
                leavingGiant=giganticCells.has(a.fromCell.join(","))
                const t=clamp(elapsed/(u.hoverTime??.3),0,1)
                const reach=u.hoverTime?t*t*(3-2*t):1-(1-t)**2
                p=p.map((v,i)=>a.from[i]+(v-a.from[i])*reach)
                redraw()
            } else if(a.point && elapsed<a.impact+(a.retract??.42)) {
                const len=distance(p,a.point)||1
                const along=d=>p.map((v,i)=>v+(a.point[i]-v)*d/len)
                if(elapsed<a.windup+(a.boltPath?a.charge:0)){
                    const progress=clamp(elapsed/a.windup,0,1)
                    const guide=[p,along(len*progress),a.boltPath,progress]
                    if(sight!=null && u===playerUnit) windup=guide
                    else drawWindup(...guide)
                }
                const t=elapsed-a.windup
                if(a.ranged && a.key!=="thorn_whip" && (board.attack?.pausedAt!=null || (t>a.charge && elapsed<a.impact))){
                    const flight=a.impact-a.windup-a.charge
                    const d=distance(p,a.contact??a.point)*(flight>0?clamp((t-a.charge)/flight,0,1):0)
                    if(a.boltPath){
                        drawGuidingBolt(a.boltPath,(t-a.charge)/flight)
                    }else if(a.key==="slingshot"){
                        ctx.fillStyle="#ffffff";circle(along(d),4);ctx.fill()
                    }else{
                        ctx.strokeStyle=a.beam?"#70cfff":"#ffda8c";ctx.lineWidth=4
                        ctx.beginPath();ctx.moveTo(...along(a.beam?0:Math.max(0,d-20)));ctx.lineTo(...along(d));ctx.stroke()
                        if(board.attack?.pausedAt!=null){ctx.fillStyle=ctx.strokeStyle;circle(along(d),4);ctx.fill()}
                    }
                }
                const offset=t<0?-14*(1-(-t/a.windup)**3):t<a.charge?-14+(a.travel+14)*(t/a.charge)**2:a.travel*(1-easeOutBack(Math.min(1,(t-a.charge)/(a.retract??.42)),2))
                p=along(offset)
                redraw()
            }
        }
        const form=formAnimations.get(u.id)
        if(form?.source && (form.paused??time)-form.start<formShrink) p=form.source
        if(grappleAnimations.has(u.id)){
            const offset=grappleOffset(u,hitTime)
            p=[p[0]+offset[0],p[1]+offset[1]]
        }
        if(shadow){
            const [token,radius]=formPose(u,time)
            concealing.delete(u.id)
            silhouettes.push([u,p,battlefieldPortrait(u.id,token),radius])
            tokenBounds.push([...p,0])
            continue
        }
        if(!u.chargingSlam && burstStarts.has(u.id)){
            const spec=u.exploded?board.burstVfx?.explosion:board.burstVfx?.prime
            const elapsed=Math.max(0,hitTime-burstStarts.get(u.id))
            if(spec && elapsed*spec.fps<1000*spec.frames){
                burstEffects.push([u.exploded?{...spec,size:u.explosionSize}:spec,Math.floor(elapsed*spec.fps/1000),p,elapsed/1000])
            }else if(u.exploded && elapsed>=burstFade) burstStarts.delete(u.id)
        }
        if(u.incenseAura){
            const aura=board.sporeEffects[u.incenseAura]
            ctx.save()
            ctx.clip(world)
            circle(p,aura.radius)
            ctx.strokeStyle=`rgba(${aura.color.join(",")},${70/255})`
            ctx.lineWidth=2
            ctx.stroke()
            ctx.restore()
        }
        if(u.burstRadius) p=[p[0]+drawBurstRange(u,p,hitTime),p[1]]
        if(activeVfx?.id===u.id && activeVfx.shake){
            const {duration,amplitude,cycles}=activeVfx.shake
            const t=clamp((time-activeVfx.at)/(duration*1000),0,1)
            p=[p[0],p[1]+amplitude*(1-t)*Math.sin(2*Math.PI*cycles*t)]
        }
        let hit=hitVisuals.get(u.id)
        if(hit && hitTime-hit.at>=flashTime+closeTime){
            hitVisuals.delete(u.id)
            hit=null
        }
        if(hit){
            const t=clamp((hitTime-hit.at)/hitShakeTime,0,1)
            if(hit.shake && t<1) p=[p[0]+hitShakeAmplitude*(1-t)*Math.sin(2*Math.PI*hitShakeCycles*t),p[1]]
            redraw()
        }
        const [token,radius]=formPose(u,time)
        const portrait=battlefieldPortrait(u.id,token)
        if(u.exploded){
            tokenBounds.push([...p,0])
            const start=burstStarts.get(u.id)
            const progress=start==null?1:clamp((hitTime-start)/burstFade,0,1)
            if(progress>=1) continue
            const size=u.diameter*(1+(burstScale-1)*progress)
            const image=images.get(portrait)
            ctx.save()
            ctx.globalAlpha=1-progress
            if(image?.naturalWidth) ctx.drawImage(image,p[0]-size/2,p[1]-size/2,size,size)
            ctx.restore()
            redraw()
            continue
        }
        tokenBounds.push([...p,u.echo && !u.hp ? 0 : radius])
        if(!radius) continue
        for(const event of conditionStarts.values()){
            if(!u.hp || event.id!==u.id) continue
            const spec=board.sporeEffects[event.kind]
            const age=Math.max(0,hitTime-event.at)/1000
            const frame=Math.floor(age*spec.fps)
            if(frame<spec.frames) burstEffects.push([{...spec,size:Math.round(u.diameter*spec.scale)},frame,p,age])
        }
        if(u.biteLayer!=null) biters.push([u,p,portrait,radius])
        else if(u.hp && u.gigantic) gigantic.push([u,p,portrait,radius])
        else if(u.aboveMushrooms || leavingGiant || giganticCells.has(u.x+","+u.y)) hovering.push([u,p,portrait,radius])
        else drawUnitToken(u,p,portrait,radius,time,elapsed)
        const selected=u.id===selectedId && !menu && u.hp>0
        if(selected || hit) labels.push([u,p,radius,hit?hitTime:time,hit,selected])
    }
    if(board.scenery?.length){
        treeLayer ??= buildTreeLayer()
        if(treeLayer){
            const living=tokenBounds.map((bounds,i)=>board.units[i].hp>0?bounds:[0,0,0])
            for(const [,p,,radius] of silhouettes) living.push([...p,radius])
            updateTrees(living,time)
            const low=treeLayer.mushrooms
            if(low) ctx.drawImage(low,0,0,low.width/treeResolution,low.height/treeResolution)
        }
    }
    gigantic.sort(([a],[b])=>b.diameter-a.diameter)
    for(const token of gigantic) drawUnitToken(...token,time,elapsed)
    if(foregroundMarkers) fillMoveMarkers(foregroundMarkers)
    for(const token of hovering) drawUnitToken(...token,time,elapsed)
    biters.sort(([a],[b])=>b.biteLayer-a.biteLayer)
    for(const token of biters) drawUnitToken(...token,time,elapsed)
    if(sporeClouds.length){
        sporeClouds=sporeClouds.filter(cloud=>{
            const spores=board.sporeEffects?.[cloud.kind]
            if(!spores) return false
            const age=Math.max(0,hitTime-cloud.at)/1000
            const frame=Math.floor(age*spores.fps)
            if(age<spores.pulse){
                const progress=age/spores.pulse
                ctx.fillStyle=`rgba(${spores.color.join(",")},${120/255*(1-progress)**0.7})`
                circle(cloud.point,spores.radius*easeOutBack(progress,1))
                ctx.fill()
                redraw()
            }else if(frame>=spores.frames) return false
            if(frame<spores.frames) drawVfxFrame(cloud.size?{...spores,size:cloud.size}:spores,frame,cloud.point,age)
            return true
        })
    }
    for(const effect of burstEffects) drawVfxFrame(...effect)
    if(treeLayer) ctx.drawImage(treeLayer,0,0,treeLayer.width/treeResolution,treeLayer.height/treeResolution)
    for(const event of growth.values()){
        if(!event.fadingProp) continue
        const [key,col,row,angle,diameter]=event.fadingProp
        const sprite=event.sprite??images.get(key)
        if(!sprite) continue
        ctx.save()
        ctx.translate(...center(col,row))
        ctx.rotate(angle*Math.PI/180)
        ctx.globalAlpha=event.opacity*event.scale
        ctx.drawImage(sprite,-diameter/2,-diameter/2,diameter,diameter)
        ctx.restore()
    }
    drawVolleyball(time)
    drawMovementSounds(time)
    for(const pose of silhouettes) drawUnitToken(...pose,time,elapsed,true)
    drawWhips(elapsed,tokenBounds)
    if(!ownGuides) drawAimPoints()
    const ownTimer=sight!=null && (board.shotClock?.id??board.reaction)===playerUnit.id
    if(!ownTimer) drawReactionTimer(time)
    drawGazeHighlight()
    if(activeVfx) drawVfx(time)
    drawGazes(hitTime,tokenBounds)
    for(const label of labels) if(sight==null || label[0]!==playerUnit) drawTokenInfo(...label)
    if(cropSight) ctx.restore()
    const clippedSight=sight!=null && drawEyeStrain(tokenBounds,time,elapsed,ownGuides,windup)
    if(sight!=null){
        for(const label of labels) if(label[0]===playerUnit) drawTokenInfo(...label)
        if(ownTimer) drawReactionTimer(time)
    }
    const levels=new Map()
    for(let j=0;j<actionFloaters.length;){
        const f=actionFloaters[j]
        const index=board.units.findIndex(u=>u.id===f.id)
        if(index<0 || time-f.at>=1000*f.duration){
            actionFloaters.splice(j,1)
            continue
        }
        const level=levels.get(f.id)??0
        if(!hiddenTokens.has(f.id) && (!clippedSight || tokenBounds[index][2])) drawActionFloater(floaters,time,tokenBounds[index],f,level)
        levels.set(f.id,level+1)
        j++
    }
    drawSpeech(tokenBounds,time)
    floatersDirty=!!(actionFloaters.length || resultFloaters.size)
    for(const f of resultFloaters.values()) drawResultFloater(floaters,time,f)
    if(clippedSight) floaters.restore()
    if(menu) positionWheel()
}
const rad=Math.PI/180
function wheelArc(x,y,r){
    const visible=angle=>{
        const px=x+r*Math.cos(angle*rad), py=y+r*Math.sin(angle*rad)
        return px>=0 && px<=width && py>=0 && py<=height
    }
    let start=0
    while(start<360 && visible(start)) start++
    if(start===360) return [-150,360]
    let run=0, longest=0, first=0
    for(let angle=start+1;angle<=start+360;angle++){
        run=visible(angle)?run+1:0
        if(run>longest){
            longest=run
            first=angle-run+1
        }
    }
    return [first+1,Math.max(3,longest-2)]
}
function wheelRadius(){
    return Math.min(mobile()?170:140,(width-8)/2,(height-8)/2)
}
const wheelMotion=matchMedia("(prefers-reduced-motion: no-preference)")
let wheelHover=null
function wheelWeights(buttons,hovered,now){
    if(!wheelHover || wheelHover.first!==buttons[0] || wheelHover.from.length!==buttons.length){
        wheelHover={first:buttons[0],hovered:null,from:buttons.map(()=>1),started:now-300}
    }
    const state=wheelHover
    const progress=wheelMotion.matches?(now-state.started)/300:1
    const ease=easeOutBack(progress,2.2)
    const weights=state.from.map((w,i)=>Math.max(.35,w+((buttons[i]===state.hovered?1.7:1)-w)*ease))
    if(state.hovered!==hovered){
        state.from=weights
        state.hovered=hovered
        state.started=now
        if(!wheelMotion.matches) return buttons.map(b=>b===hovered?1.7:1)
    }
    if(now-state.started<300 && wheelMotion.matches) redraw()
    return weights
}
function positionWheel(hovered=$("wheel").querySelector(".sector:enabled:hover")){
    const root=$("wheel")
    const [x,y]=screen(pos(me))
    const outer=mobile()?170:140, inner=mobile()?42:34
    const scale=wheelRadius()/outer
    const [start,span]=wheelArc(x,y,outer*scale)
    const buttons=Array.from(root.children)
    const gap=mobile()?5:4
    const weights=wheelWeights(buttons,hovered,performance.now())
    const total=weights.reduce((sum,w)=>sum+w,0)
    root.style.left=x+"px"
    root.style.top=y+"px"
    root.style.transform="scale("+scale+")"
    let angle=start
    for(const [i,b] of buttons.entries()){
        const sector=span*weights[i]/total
        const mid=(angle+sector/2)*rad
        const shape=[]
        for(const radius of [outer,inner]){
            for(let j=0;j<=48;j++){
                const t=radius===outer?j/48:1-j/48
                const a=(angle+gap/2+t*(sector-gap))*rad
                shape.push((outer+radius*Math.cos(a))+"px "+(outer+radius*Math.sin(a))+"px")
            }
        }
        b.style.width=b.style.height=2*outer+"px"
        b.style.clipPath="polygon("+shape.join(",")+")"
        const caption=b.firstElementChild
        const radius=(outer+inner)/2
        caption.style.left=(outer+radius*Math.cos(mid))+"px"
        caption.style.top=(outer+radius*Math.sin(mid))+"px"
        caption.style.fontSize=clamp((span/buttons.length-gap)*rad*radius/4.4,mobile()?10:8,mobile()?19:16)+"px"
        angle+=sector
    }
}
let pressedSector=null
document.addEventListener("pointerdown",e=>{
    pressedSector=e.target.closest("#wheel .sector:enabled")
},true)
$("wheel").onpointercancel=()=>{pressedSector=null}
$("wheel").addEventListener("click",e=>{
    if(e.detail && e.target.closest(".sector")!==pressedSector) e.stopPropagation()
    pressedSector=null
},true)
function reactionWheelOpen(){
    return menu==="reaction" || menu==="volleyball_attack" || menu==="volleyball_receive"
}
function wheel(which){
    if(!live || !me || pending || !me.hp) return
    canvas.style.cursor="grab"
    selectToken(me.id)
    menu=board.volleyball && me.movementOnly && which==="main" ? "volleyball_move" : which
    target=null
    aimPoints=[]
    const root=$("wheel")
    root.hidden=false
    root.replaceChildren()
    refreshWheel()
}
function wheelOptions(){
    if(board.reaction!=null && board.reaction!==me.id) return normalUnits.find(u=>u.id===me.id)??me
    return me
}
function aimingServe(){
    return target==="serve_normal" || target==="serve_float" || target==="serve_jump" || target==="serve_sky"
}
function aimingLeap(){
    return target==="dive" || target==="jump_spike"
}
function validAim(){
    if(target==="return_target") return board.reaction===me.id && !!board.returnTiles?.length
    if(aimingServe()) return board.volleyball && (target==="serve_jump"?me.canJumpServe:me.canServe)
    if(target==="scoot") return !!me.scootCells?.length
    if(aimingLeap()) return !!me.diveCells?.length && (target==="dive" || me.canJumpSpike)
    if(target==="move") return me.moves.length>0
    const option=aimOption()
    if(!option || option.enabled===false || option.ready===false) return false
    return !!option.menu || (me.action && (me.initiativeLeader??me.summoner??me.id)===board.turn)
}
function volleyballButtons(){
    if(menu==="reaction") return [
        ["Attack",()=>wheel("volleyball_attack"),board.canOverpass],
        ["Receive",()=>wheel("volleyball_receive"),board.canBlock || board.canSet]
    ]
    if(menu==="volleyball_attack") return [
        ["Cancel",()=>wheel("reaction"),true],
        ["Spike",()=>send("spike"),board.canSpike],["Dump",()=>send("dump"),board.canDump],
        ["Overpass",()=>send("overpass"),board.canOverpass]
    ]
    if(menu==="volleyball_receive"){
        const choices=[["Cancel",()=>wheel("reaction"),true]]
        if(board.ball.kind!=="set" && board.ball.kind!=="quickset") choices.push(["Block",()=>send("block"),board.canBlock])
        choices.push(["Set",()=>send("set"),board.canSet],["Quickset",()=>send("quickset"),board.canQuickset])
        return choices
    }
    if(menu==="serve") return [["Cancel",()=>wheel("main"),true],["Normal",()=>send("serve_normal",{key:"aim"}),me.canServe],["Float",()=>send("serve_float",{key:"aim"}),me.canServe],["Jump",()=>send("serve_jump",{key:"aim"}),me.canJumpServe],["Sky Ball",()=>send("serve_sky",{key:"aim"}),me.canServe]]
    if(menu==="volleyball_move" || me.movementOnly) return [
        ...me.movementOnly?[]:[["Cancel",()=>wheel("main"),true]],
        ["Reposition",()=>aim("move"),!!me.moves.length,board.freeMovement?null:"("+me.speed+"ft)"],
        ...(me.scootCells?.length?[["Scoot",()=>aim("scoot"),true]]:[]),
        ...(board.ball?[
            ["Hold",()=>send("hold"),me.canHold],
            ["Dive",()=>aim("dive"),!!me.diveCells.length],
            ["Jump Spike",()=>aim("jump_spike"),me.canJumpSpike && !!me.diveCells.length]
        ]:[])
    ]
    return [["Serve",()=>wheel("serve"),!!me.canServe],
        board.ball?["Move",()=>wheel("volleyball_move"),true]:["Move",()=>aim("move"),!!me.moves.length]]
}
function combatButtons(turn,which=menu){
    const menu=which
    const action=turn && me.action
    const {powers=[],attackPages}=wheelOptions()
    const group=name=>powers.filter(p=>p.menu===name).map(p=>[p.name,()=>p.aim?aim(p.key):send("power",{key:p.key}),p.enabled!==false,null,p.active])
    const attackParents={melee:"attacks",ranged:"attacks",prepare_melee:"prepare_attacks",prepare_ranged:"prepare_attacks"}
    const page=attackParents[menu]??menu
    let buttons={
        utility:[[me.prone?"Stand Up":"Prone",()=>send("prone"),me.canProne,null,me.prone],...group("utility")],spells:group("spells"),prepare:[],prepare_attacks:group("prepare_attacks"),prepare_ddd:group("prepare_ddd"),prepare_spells:group("prepare_spells"),
        haste:group("haste"),reaction:group("reaction"),
        swap_incense:(me.incense??[]).map(([key,name,count])=>[name,()=>send("power",{key}),
            powers.some(p=>p.menu==="swap_incense" && p.key===key && p.enabled!==false),count]),
        main:[["Action",()=>wheel("actions"),action],["Bonus Action",()=>wheel("bonus"),turn && (me.bonuses.length>0 || powers.some(p=>p.menu==="bonus"))],["Move",()=>aim("move"),!!me.moves.length,"("+me.speed+"ft)"],["Special",()=>wheel("utility"),true]],
        actions:[["Attack",()=>wheel("attacks"),action && (me.attacks.some(a=>a.ready!==false) || powers.some(p=>p.menu==="attacks"))],["General Utility",()=>wheel("ddd"),action && me.other!==false]],
        attacks:me.attacks.map(a=>[a.name,()=>a.instant?send("attack",{key:a.key,x:me.center[0],y:me.center[1]}):aim(a.key),action && a.ready!==false,a.counter]),
        ddd:me.generalActions.map(key=>[key[0].toUpperCase()+key.slice(1),()=>send("ddd",{key}),action]),
        bonus:me.bonuses.map(key=>[key.split("_").map(word=>word[0].toUpperCase()+word.slice(1)).join(" "),()=>send("bonus",{key}),turn])
    }[page]
    if(menu==="main" && me.summoner==null) buttons.push(["End Turn",()=>send("end"),turn])
    if(page==="actions" || page==="attacks" || page==="bonus") buttons.push(...group(page))
    if(page==="actions" && me.incense) buttons.push(["Swap Incense",()=>wheel("swap_incense"),action && me.other!==false && me.incense.length>0])
    if(attackPages && (page==="attacks" || page==="prepare_attacks")){
        const options=powers.filter(p=>p.menu===page)
        if(page==="attacks") options.unshift(...me.attacks)
        const pages=options.map(a=>attackPages[a.key])
        if(page!==menu) buttons=buttons.filter((_,i)=>pages[i]===menu)
        else buttons=buttons.flatMap((button,i)=>{
            const key=pages[i]
            if(!key) return [button]
            if(pages.indexOf(key)!==i) return []
            const enabled=buttons.some((b,j)=>pages[j]===key && b[2])
            return [[key.endsWith("melee")?"Melee":"Ranged",()=>wheel(key),enabled]]
        })
    }
    for(const [key,label,where] of [["haste","Haste","main"],["spells","Spells","actions"],["prepare","Prepare","actions"],
        ["prepare_attacks","Attacks","prepare"],["prepare_ddd","General Utility","prepare"],["prepare_spells","Spells","prepare"]]){
        if(menu===where && powers.some(p=>p.menu===key || (key==="prepare" && p.menu.startsWith("prepare_")))) buttons.push([label,()=>wheel(key),true])
    }
    const parent={...attackParents,attacks:"actions",ddd:"actions",swap_incense:"actions",actions:"main",bonus:"main",spells:"actions",prepare:"actions",prepare_attacks:"prepare",prepare_ddd:"prepare",prepare_spells:"prepare",utility:"main",haste:"main"}[menu]
    if(parent) buttons.unshift(["Cancel",()=>wheel(parent),true])
    return buttons
}
function refreshWheel(){
    const root=$("wheel")
    const turn=(me.initiativeLeader??me.summoner??me.id)===board.turn
    const buttons=board.volleyball?volleyballButtons():combatButtons(turn)
    while(root.childElementCount>buttons.length) root.lastElementChild.remove()
    for(const [i,[label,handler,on,sub,active]] of buttons.entries()){
        const b=root.children[i]??node("button",null,"sector")
        b.classList.toggle("active",!!active)
        b.disabled=!on
        b.onclick=handler
        b.onpointerenter=e=>{
            if(e.pointerType==="mouse" && on) positionWheel(b)
        }
        b.onpointerleave=e=>{
            if(e.pointerType==="mouse" && menu && b.isConnected) positionWheel()
        }
        const title=label.replaceAll(" ","\n")
        if(b.textContent!==title+(sub||"")){
            const caption=node("span",title)
            if(sub) caption.append(node("small",sub))
            b.replaceChildren(caption)
        }
        if(!b.parentNode) root.append(b)
    }
    positionWheel()
    redraw()
}
function aim(key){
    closeMenu()
    aimPointer=null
    bloomAim=null
    target=key
    const option=aimOption()
    if(option && option.menu!=="reaction" && !board.redirect){
        const [tag,color]=announcementStyles[option.kind??(option.menu?"action":"attack")]
        announceAction({...announcementTiming,id:me.id,label:option.name,tag,color})
    }
    aimStarted=performance.now()
    canvas.style.cursor="crosshair"
    redraw()
}
function aimedAbility(){
    return target==="use_prepared"?me?.prepared:target
}
function aimOption(){
    if(!me) return null
    return me.attacks.find(a=>a.key===target)??wheelOptions().powers?.find(a=>a.key===target && a.aim)
}
function cancelAim(){
    if((board.redirect || board.returnTiles?.length) && board.reaction===me.id) return
    if(board.volleyball && board.ball && (target==="move" || aimingLeap() || target==="scoot")) return wheel("volleyball_move")
    if(target) wheel(aimingServe()?"serve":target==="move"?"main":wheelOptions().attackPages?.[target]??aimOption()?.menu??"attacks")
    else closeMenu()
}
const hitTest=document.createElement("canvas").getContext("2d")
function tokenAt(at){
    const priority=u=>u.gigantic?u.diameter:0
    return board.units.filter(u=>u.hp>0 && !hiddenTokens.has(u.id))
        .sort((a,b)=>priority(a)-priority(b))
        .find(u=>distance(at,pos(u))<=20 || u.cells?.some(c=>hitTest.isPointInPath(hex(...c),...at)))
}
function tap(p){
    if(!live || !me || pending || board.setFade) return
    if(target==="return_target"){
        const cell=board.returnTiles.find(([x,y])=>hitTest.isPointInPath(hex(x,y),...point(p)))
        if(cell && validAim()) send(target,{x:cell[0],y:cell[1]})
        return
    }
    if(board.reaction===me.id && aimOption()?.menu!=="reaction") return
    if(target && (movementAction(target) || aimingServe()?movementBusy():board.busy) && board.reaction!==me.id) return
    input.blur()
    const at=point(p)
    const own=me.moveCells && me.cells.some(c=>hitTest.isPointInPath(hex(...c),...at))
    const picked=target?null:tokenAt(at)
    const covered=me.gigantic && picked && picked!==me
    if(!covered && (own || distance(at,pos(me))<=(target?20:Math.max(20,15/view.z))) && !["bloom","decay","sleep","arcane_touch","healing_word","sanctuary","geyser","whirlpool","erupt","flood","replenish"].includes(aimedAbility())){
        if(menu || target) cancelAim()
        else if(selectedId===me.id || me.movementOnly) wheel("main")
        else if(me.hp>0) selectToken(me.id)
        return
    }
    if(aimingServe()){
        const cell=board.servePreview.targets[me.volleyballTeam].find(([x,y])=>hitTest.isPointInPath(hex(x,y),...at))
        if(!cell || !validAim()) return cancelAim()
        send(target,{x:cell[0],y:cell[1]})
        return
    }
    if(aimingLeap() || target==="scoot"){
        const cells=target==="scoot"?me.scootCells:me.diveCells
        const cell=cells?.find(([x,y])=>hitTest.isPointInPath(hex(x,y),...at))
        if(!cell) return cancelAim()
        send(target,{x:cell[0],y:cell[1]})
        return
    }
    if(target==="move"){
        const offset=pos(me).map((v,i)=>v-center(me.x,me.y)[i])
        const score=c=>distance(at,center(...c).map((v,i)=>v+offset[i]))
        const cell=me.moves.filter((c,i)=>(me.moveCells?.[i]??[c]).some(tile=>
            hitTest.isPointInPath(hex(...tile),...at)
        )).sort((a,b)=>score(a)-score(b))[0]
        if(cell) send("move",{x:cell[0],y:cell[1]})
        else {
            const other=board.units.find(u=>u!==me && u.hp && controls(u) && distance(at,pos(u))<=20)
            if(!other) return cancelAim()
            closeMenu()
            selectToken(other.id)
        }
    } else if(target){
        const attack=aimOption()
        if(!attack || !hitTest.isPointInPath(world,...at)) return cancelAim()
        const visible=aimedAbility()==="piercing_gaze"?me.gazeTargets:attack.visibleTargets
        if(visible && (!visible.includes(tokenAt(at)?.id) || distance(at,pos(me))>(me.sightRadius??Infinity))) return
        if(attack.bands.length && distance(at,pos(me))>attack.bands.at(-1)[1]) return
        if(aimPoints.length+1<(attack.points??(target==="eldritch_blast"?2:1))){
            aimPoints.push(at)
            redraw()
            return
        }
        const args={key:target,x:at[0],y:at[1]}
        if(target==="eldritch_blast") args.second=aimPoints[0]
        else if(aimPoints.length) args.prior=aimPoints
        send(attack.menu?"power":"attack",args)
    } else {
        closeMenu()
        selectToken(picked?.id??null)
        if(picked?.movementOnly && me.id===picked.id) wheel("volleyball_move")
    }
}
const xy=e=>[e.clientX,e.clientY-canvas.getBoundingClientRect().top]
function measure(){
    const [a,b]=pointers.values()
    return {mid:a.map((v,i)=>(v+b[i])/2),span:Math.max(10,distance(a,b))}
}
canvas.oncontextmenu=e=>{
    if(!target) return
    e.preventDefault()
    if(e.button===2) cancelAim()
}
canvas.onpointerdown=e=>{
    if(e.button===2 || !world || pointers.size>=2) return
    input.blur()
    if(areaRadii[aimedAbility()]){
        aimPointer=xy(e)
        redraw()
    }
    canvas.setPointerCapture(e.pointerId)
    pointers.set(e.pointerId,xy(e))
    if(pointers.size===2){pinch=measure();pan=null}
    else pan={start:xy(e),moved:false}
}
canvas.onpointermove=e=>{
    if(target==="fissure" || areaRadii[aimedAbility()]){
        aimPointer=xy(e)
        redraw()
    }
    if(!pointers.has(e.pointerId)) return
    const prev=pointers.get(e.pointerId), now=xy(e)
    pointers.set(e.pointerId,now)
    if(pinch){
        const next=measure()
        zoom(pinch.mid,next.mid,view.z*next.span/pinch.span)
        pinch=next
    } else if(pan && (pan.moved || distance(pan.start,now)>5)){
        zoom(pan.moved?prev:pan.start,now,view.z)
        pan.moved=true
    }
}
canvas.onpointerup=canvas.onpointercancel=e=>{
    if(!pointers.delete(e.pointerId)) return
    if(e.type==="pointerup" && pan && !pan.moved && distance(xy(e),pan.start)<6) tap(xy(e))
    pinch=null
    pan=pointers.size?{moved:true}:null
}
canvas.onwheel=e=>{
    e.preventDefault()
    if(world) zoom(xy(e),xy(e),view.z*Math.exp(-e.deltaY*.0017))
}
window.onkeydown=e=>{
    if(e.defaultPrevented || e.isComposing) return
    if(e.key==="Escape"){
        if((board?.redirect || board?.returnTiles?.length) && board.reaction===me?.id) return
        if(!menu && !target) selectToken(null)
        closeMenu()
        input.blur()
        return
    }
    if(!live || !board || e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey ||
       e.target.isContentEditable || e.target.matches?.("input,textarea,select")) return
    if(e.key==="Enter"){
        e.preventDefault()
        toggleChat(true)
        input.focus()
        return
    }
    if(e.key==="`"){
        e.preventDefault()
        if(panel.open) dismissSheet()
        else $("profile").click()
        return
    }
    if(panel.open || !me?.hp || pending || movementBusy() || board.reaction!=null) return
    const key=e.key.toLowerCase()
    const label={m:"Move",a:"Action",b:"Bonus Action",s:"Special",e:"End Turn"}[key]
    if(!label) return
    if(board.volleyball){
        if(key==="m" && me.moves.length){
            selectToken(me.id)
            aim("move")
        }else if(key==="a" && me.canServe) wheel("serve")
        return
    }
    const turn=(me.initiativeLeader??me.summoner??me.id)===board.turn
    const button=combatButtons(turn,"main").find(([name])=>name===label)
    if(!button?.[2] || (key==="e" && board.busy)) return
    e.preventDefault()
    selectToken(me.id)
    button[1]()
}
window.onresize=resize
resize()
function joinTable(){
    $("register").hidden=true
    $("welcome").textContent="who u playin"
    if(!room || !/^[A-Za-z0-9_-]{1,64}$/.test(room) || !ticket){
        $("explain").textContent="Open the table link from your DM to choose a character."
        return
    }
    $("explain").textContent="Waiting for the DM to open the table."
    crypto.subtle.digest("SHA-256",new TextEncoder().encode(client)).then(hash=>{
        receipt=hexBytes(new Uint8Array(hash))
        connect()
    })
}


function cleanName(value){
    const name=value?.trim().replace(/\s+/g," ")
    return name && name.length<=40 && !/[\p{C}]/u.test(name)?name:""
}
$("register").onsubmit=e=>{
    e.preventDefault()
    playerName=cleanName($("playerName").value)
    if(!playerName){
        $("explain").textContent="Enter a name to continue."
        $("playerName").focus()
        return
    }
    try{localStorage.setItem(nameKey,playerName)}catch{}
    joinTable()
}
try{playerName=cleanName(localStorage.getItem(nameKey))}catch{}
if(playerName) joinTable()
else $("playerName").focus()
