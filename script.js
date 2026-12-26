'use strict';
const $=id=>document.getElementById(id);
const CHUNK=64*1024,MAX_FILE=50*1024*1024,MAX_TEXT=20000,MAX_PASS=1024,MAX_LABEL=80;
const ROOM_TTL=15*60*1000,APPROVAL_TTL=60*1000,JOIN_TTL=25*1000;
let peer=null,conn=null,pending=null,room='',isHost=false,approved=false,incoming=null;
let roomTimer=null,pendingTimer=null,joinTimer=null,heartbeatTimer=null,countdownTimer=null,roomExpiresAt=0,lastPong=0,joinAttempts=0,sending=false;
const acks=new Map(),blobUrls=new Set();
function toast(m){const t=$('toast');t.textContent=m;t.classList.add('show');clearTimeout(toast.t);toast.t=setTimeout(()=>t.classList.remove('show'),3000)}
function setStatus(m,on=false){$('status').textContent=m;$('status').classList.toggle('on',on)}
function ready(){return !!(conn&&conn.open&&approved)}
function setEnabled(){const ok=ready()&&!sending;['sendText','sendPass','sendFile'].forEach(id=>$(id).disabled=!ok);$('disconnectBtn').hidden=!peer;$('createBtn').disabled=!!peer;$('joinBtn').disabled=!!peer&&!approved;$('modeCreate').disabled=approved;$('modeJoin').disabled=approved}
let selectedMode='';
function showMode(mode){selectedMode=mode;$('createSection').hidden=mode!=='create';$('joinSection').hidden=mode!=='join';$('modeCreate').classList.toggle('active',mode==='create');$('modeJoin').classList.toggle('active',mode==='join');$('modeCreate').setAttribute('aria-pressed',mode==='create'?'true':'false');$('modeJoin').setAttribute('aria-pressed',mode==='join'?'true':'false')}
let receivedCount=0;
function showSection(target){
  $('sectionTabs').hidden=false;
  $('sendCard').hidden=target!=='sendCard';
  $('receivedCard').hidden=target!=='receivedCard';
  document.querySelectorAll('.sectionTab').forEach(b=>{const on=b.dataset.target===target;b.classList.toggle('active',on);b.setAttribute('aria-pressed',on?'true':'false')});
  if(target==='receivedCard'){receivedCount=0;$('receivedBadge').hidden=true}
}
function markReceived(){
  if($('receivedCard').hidden){receivedCount++;const badge=$('receivedBadge');badge.textContent=receivedCount>9?'9+':String(receivedCount);badge.hidden=false}
}
function randomDigits(n){let s='';const a=new Uint32Array(n);crypto.getRandomValues(a);for(let i=0;i<n;i++)s+=String(a[i]%10);return s}
function makeCode(){return randomDigits(5)}
function cleanCode(v){return (v||'').replace(/\D/g,'').slice(0,5)}
function roomLink(){return location.origin+location.pathname+'?room='+room}
function peerId(code){return 'sharely-v3-'+code}
function updateInvites(){
  const link=roomLink(),text='Join my Sharely room. Code: '+room+' Link: '+link;
  $('inviteWhatsApp').href='https://wa.me/?text='+encodeURIComponent(text);
  $('inviteTelegram').href='https://t.me/share/url?url='+encodeURIComponent(link)+'&text='+encodeURIComponent('Join my Sharely room. Code: '+room);
  $('inviteEmail').href='mailto:?subject='+encodeURIComponent('Sharely room invite')+'&body='+encodeURIComponent(text);
}
function startCountdown(){
  clearInterval(countdownTimer);roomExpiresAt=Date.now()+ROOM_TTL;
  const tick=()=>{const left=Math.max(0,roomExpiresAt-Date.now());const m=Math.floor(left/60000),sec=Math.floor(left%60000/1000);const el=$('roomCountdown');if(el)el.textContent=m+':'+String(sec).padStart(2,'0');if(left<=0)clearInterval(countdownTimer)};
  tick();countdownTimer=setInterval(tick,1000);
}
function drawQr(text){
  const qr=qrcode(0,'M');qr.addData(text);qr.make();
  const count=qr.getModuleCount(),quiet=4,scale=Math.max(4,Math.floor(198/(count+quiet*2))),size=(count+quiet*2)*scale;
  const canvas=document.createElement('canvas');canvas.width=size;canvas.height=size;canvas.setAttribute('role','img');canvas.setAttribute('aria-label','QR code to join room '+room);
  const ctx=canvas.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,size,size);ctx.fillStyle='#000';
  for(let r=0;r<count;r++)for(let c=0;c<count;c++)if(qr.isDark(r,c))ctx.fillRect((c+quiet)*scale,(r+quiet)*scale,scale,scale);
  $('qr').replaceChildren(canvas);
}
function id(){const a=new Uint8Array(12);crypto.getRandomValues(a);return [...a].map(x=>x.toString(16).padStart(2,'0')).join('')}
async function copyText(t,msg,sensitive=false){
  try{await navigator.clipboard.writeText(t);toast(msg);if(sensitive)$('safetyBar').hidden=false;
    if(sensitive)setTimeout(async()=>{try{if(await navigator.clipboard.readText()===t)await navigator.clipboard.writeText('')}catch(e){}},30000);
  }catch(e){
    const ta=document.createElement('textarea');ta.value=t;ta.style.position='fixed';ta.style.opacity='0';document.body.append(ta);ta.select();
    try{document.execCommand('copy');toast(msg);if(sensitive)$('safetyBar').hidden=false}catch(_){toast('Copy failed')}ta.remove();
  }
}
function clearTimers(){[roomTimer,pendingTimer,joinTimer,heartbeatTimer,countdownTimer].forEach(t=>t&&clearTimeout(t));roomTimer=pendingTimer=joinTimer=heartbeatTimer=countdownTimer=null}
function failAcks(){for(const [,a] of acks){clearTimeout(a.timer);a.reject(new Error('Disconnected'))}acks.clear()}
function resetPeer(sendBye=false){
  clearTimers();failAcks();
  try{if(sendBye&&conn&&conn.open)conn.send({type:'bye'})}catch(e){}
  try{conn&&conn.close()}catch(e){}try{pending&&pending!==conn&&pending.close()}catch(e){}try{peer&&peer.destroy()}catch(e){}
  peer=null;conn=null;pending=null;approved=false;incoming=null;sending=false;
  $('approveBox').hidden=true;$('verifyBox').hidden=true;$('recvProgress').hidden=true;$('sendProgressWrap').hidden=true;setEnabled();
}
function disconnect(message='Disconnected'){resetPeer(true);setStatus('Not connected');$('roomBox').hidden=true;$('createBtn').hidden=false;room='';toast(message)}
function startHeartbeat(){
  clearTimeout(heartbeatTimer);lastPong=Date.now();
  const tick=()=>{
    if(!ready())return;
    if(Date.now()-lastPong>45000){disconnect('Connection lost');return}
    try{conn.send({type:'ping',at:Date.now()})}catch(e){}
    heartbeatTimer=setTimeout(tick,15000);
  };heartbeatTimer=setTimeout(tick,15000);
}
function wire(c){
  c.on('data',data=>handleData(c,data));
  c.on('close',()=>{
    if(pending===c){pending=null;$('approveBox').hidden=true;if(isHost&&!conn)setStatus('Waiting for device')}
    if(conn===c){conn=null;approved=false;incoming=null;clearTimeout(heartbeatTimer);setStatus('Disconnected');setEnabled();toast('Other device disconnected')}
  });
  c.on('error',()=>toast('Connection error'));
}
function acceptConnection(c){
  clearTimeout(pendingTimer);clearTimeout(joinTimer);clearTimeout(roomTimer);
  conn=c;pending=null;approved=true;$('approveBox').hidden=true;$('verifyBox').hidden=true;showSection('sendCard');
  setStatus('Connected',true);setEnabled();startHeartbeat();toast('Connected');
  if(isHost){try{c.send({type:'accepted',version:3})}catch(e){}}
}
function rejectPending(reason='Host rejected'){
  if(!pending)return;const c=pending;pending=null;clearTimeout(pendingTimer);
  try{c.send({type:'rejected',reason})}catch(e){}setTimeout(()=>{try{c.close()}catch(e){}},250);
  $('approveBox').hidden=true;if(isHost&&!conn)setStatus('Waiting for device');
}
function sendAck(c,ackId,ok=true,reason=''){try{c.send({type:'ack',id:ackId,ok,reason})}catch(e){}}
function waitAck(ackId,timeout=15000){
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>{acks.delete(ackId);reject(new Error('No delivery confirmation'))},timeout);
    acks.set(ackId,{resolve,reject,timer});
  });
}
async function sendConfirmed(payload,timeout=15000){
  if(!ready())throw new Error('Not connected');
  const ackId=id();payload.id=ackId;const p=waitAck(ackId,timeout);conn.send(payload);await p;
}
function validString(v,max){return typeof v==='string'&&v.length<=max}
function cleanName(v){
  const base=String(v||'file').split(/[\\/]/).pop().replace(/[\u0000-\u001f\u007f]/g,'').trim().slice(0,120);
  return base&&base!=='.'&&base!=='..'?base:'file';
}
async function sha256(buffer){
  const h=await crypto.subtle.digest('SHA-256',buffer);
  return [...new Uint8Array(h)].map(x=>x.toString(16).padStart(2,'0')).join('');
}
function handleData(c,data){
  if(!data||typeof data!=='object'||Array.isArray(data))return;
  if(data.type==='hello'&&isHost){
    if(data.version!==3||!/^\d{4}$/.test(data.verify||'')){try{c.send({type:'rejected',reason:'Update Sharely and try again'})}catch(e){}setTimeout(()=>c.close(),250);return}
    if((conn&&conn.open)||pending){try{c.send({type:'rejected',reason:'Room busy'})}catch(e){}setTimeout(()=>c.close(),250);return}
    if(joinAttempts>=5){try{c.send({type:'rejected',reason:'Too many attempts. Create a new room.'})}catch(e){}setTimeout(()=>c.close(),250);return}
    joinAttempts++;pending=c;$('approveCode').textContent=data.verify;$('approveBox').hidden=false;setStatus('Approval needed');toast('Approve the other device');
    clearTimeout(pendingTimer);pendingTimer=setTimeout(()=>rejectPending('Approval timed out'),APPROVAL_TTL);return;
  }
  if(data.type==='accepted'&&!isHost&&c===pending){acceptConnection(c);return}
  if(data.type==='rejected'&&c===pending){clearTimeout(joinTimer);toast(validString(data.reason,100)?data.reason:'Rejected');setStatus('Rejected');resetPeer();return}
  if(c!==conn||!approved)return;
  if(data.type==='ping'){try{c.send({type:'pong',at:data.at})}catch(e){}return}
  if(data.type==='pong'){lastPong=Date.now();return}
  if(data.type==='bye'){conn=null;approved=false;setStatus('Disconnected');setEnabled();toast('Other device disconnected');return}
  if(data.type==='ack'&&typeof data.id==='string'){
    const a=acks.get(data.id);if(!a)return;acks.delete(data.id);clearTimeout(a.timer);
    data.ok?a.resolve():a.reject(new Error(validString(data.reason,100)?data.reason:'Delivery failed'));return;
  }
  if(data.type==='text'){
    if(!validString(data.value,MAX_TEXT)||!data.value){sendAck(c,data.id,false,'Invalid text');return}
    addReceived('Text',data.value);sendAck(c,data.id);return;
  }
  if(data.type==='password'){
    if(!validString(data.value,MAX_PASS)||!data.value||!validString(data.label||'',MAX_LABEL)){sendAck(c,data.id,false,'Invalid password');return}
    addReceived('Password'+(data.label?' · '+data.label:''),data.value,true);$('safetyBar').hidden=false;sendAck(c,data.id);return;
  }
  if(data.type==='file-start'){
    if(incoming||!Number.isSafeInteger(data.size)||data.size<0||data.size>MAX_FILE||!validString(data.mime||'',100)||!/^[a-f0-9]{64}$/.test(data.sha256||'')){
      sendAck(c,data.id,false,'Invalid file');return;
    }
    incoming={id:data.id,name:cleanName(data.name),size:data.size,mime:data.mime||'application/octet-stream',sha256:data.sha256,parts:[],received:0,seq:0,started:Date.now()};
    $('recvProgress').hidden=false;$('recvProgress').value=0;toast('Receiving '+incoming.name);return;
  }
  if(data.type==='file-chunk'&&incoming&&data.id===incoming.id){
    if(data.seq!==incoming.seq){sendAck(c,incoming.id,false,'File chunk missing');incoming=null;$('recvProgress').hidden=true;return}
    let buf=data.data;
    if(buf instanceof Uint8Array)buf=buf.buffer.slice(buf.byteOffset,buf.byteOffset+buf.byteLength);
    if(!(buf instanceof ArrayBuffer)||buf.byteLength>CHUNK||incoming.received+buf.byteLength>incoming.size){
      sendAck(c,incoming.id,false,'Invalid file chunk');incoming=null;$('recvProgress').hidden=true;return;
    }
    incoming.parts.push(buf);incoming.received+=buf.byteLength;incoming.seq++;
    $('recvProgress').value=incoming.size?Math.min(100,incoming.received/incoming.size*100):100;return;
  }
  if(data.type==='file-end'&&incoming&&data.id===incoming.id){
    const f=incoming;incoming=null;
    (async()=>{
      try{
        if(f.received!==f.size)throw new Error('Incomplete file');
        const blob=new Blob(f.parts,{type:f.mime});
        if(await sha256(await blob.arrayBuffer())!==f.sha256)throw new Error('File checksum failed');
        addFileReceived(f.name,blob);sendAck(c,f.id);toast('File received and verified');
      }catch(e){sendAck(c,f.id,false,e.message);toast(e.message)}
      $('recvProgress').hidden=true;
    })();
  }
}
function createRoom(retries=0){
  resetPeer();isHost=true;joinAttempts=0;room=makeCode();
  $('roomCode').textContent=room;$('roomBox').hidden=false;$('createBtn').hidden=true;$('qr').innerHTML='';
  drawQr(roomLink());updateInvites();startCountdown();
  setStatus('Creating room');setEnabled();
  peer=new Peer(peerId(room),{debug:0});
  peer.on('open',()=>{
    setStatus('Waiting for device');toast('Room created');
    clearTimeout(roomTimer);roomTimer=setTimeout(()=>{if(!conn)disconnect('Room expired. Create a new room.')},ROOM_TTL);
  });
  peer.on('connection',c=>wire(c));
  peer.on('error',e=>{
    if(e.type==='unavailable-id'&&retries<5){createRoom(retries+1);return}
    if(!approved){setStatus('Error');toast('Could not create room. Try again.')}
  });
  peer.on('disconnected',()=>{if(peer&&!peer.destroyed&&!approved)peer.reconnect()});
}
function joinRoom(code){
  code=cleanCode(code||$('joinCode').value);
  if(code.length!==5){toast('Enter exactly 5 digits');$('joinCode').focus();return}
  resetPeer();isHost=false;room=code;$('joinCode').value=code;setStatus('Connecting');setEnabled();
  const verify=randomDigits(4);$('verifyCode').textContent=verify;$('verifyBox').hidden=false;
  peer=new Peer(undefined,{debug:0});
  peer.on('open',()=>{
    const c=peer.connect(peerId(room),{reliable:true,serialization:'binary'});wire(c);
    c.on('open',()=>{pending=c;setStatus('Waiting approval');c.send({type:'hello',version:3,verify})});
  });
  peer.on('error',e=>{
    if(approved)return;clearTimeout(joinTimer);
    setStatus('Error');toast(e.type==='peer-unavailable'?'Room not found. Check code.':'Could not connect. Try again.');resetPeer();
  });
  peer.on('disconnected',()=>{if(peer&&!peer.destroyed&&!approved)peer.reconnect()});
  clearTimeout(joinTimer);joinTimer=setTimeout(()=>{if(!approved){toast('Connection timed out');resetPeer();setStatus('Not connected')}},JOIN_TTL);
}
function addReceived(kind,value,isPassword=false){
  markReceived();
  $('emptyReceived')?.remove();
  const box=document.createElement('div');box.className='item';
  const k=document.createElement('div');k.className='kind';k.textContent=kind;
  const v=document.createElement('div');v.className='value';v.textContent=isPassword?'••••••••':value;
  const row=document.createElement('div');row.className='row';let hideTimer=null;
  if(isPassword){
    const show=document.createElement('button');show.textContent='Show';
    const hide=()=>{v.textContent='••••••••';show.textContent='Show';clearTimeout(hideTimer)};
    show.onclick=()=>{
      if(v.textContent.startsWith('•')){v.textContent=value;show.textContent='Hide';hideTimer=setTimeout(hide,30000)}else hide();
    };
    box._hidePassword=hide;row.append(show);
  }
  const copy=document.createElement('button');copy.textContent='Copy';copy.onclick=()=>copyText(value,'Copied',isPassword);
  row.append(copy);box.append(k,v,row);$('received').prepend(box);
}
function addFileReceived(name,blob){
  markReceived();
  $('emptyReceived')?.remove();
  const box=document.createElement('div');box.className='item';
  const k=document.createElement('div');k.className='kind';k.textContent='File · verified';
  const v=document.createElement('div');v.className='value';v.textContent=name+' ('+formatSize(blob.size)+')';
  const a=document.createElement('a');a.className='download';a.textContent='Download';
  a.href=URL.createObjectURL(blob);blobUrls.add(a.href);a.download=name;
  box.append(k,v,a);$('received').prepend(box);
}
function formatSize(n){if(n<1024)return n+' B';if(n<1048576)return (n/1024).toFixed(1)+' KB';return (n/1048576).toFixed(1)+' MB'}
async function waitBackpressure(){
  const dc=conn&&conn.dataChannel;
  while(dc&&dc.bufferedAmount>1024*1024){
    if(!ready())throw new Error('Disconnected');
    await new Promise(r=>setTimeout(r,40));
  }
}
async function sendFile(){
  const f=$('fileInput').files[0];
  if(!f){toast('Choose a file');return}
  if(f.size>MAX_FILE){toast('File is larger than 50 MB');return}
  if(!ready()||sending)return;
  sending=true;setEnabled();$('sendProgressWrap').hidden=false;$('sendProgress').value=0;$('sendProgressText').textContent='Sending… 0%';
  try{
    const buffer=await f.arrayBuffer(),hash=await sha256(buffer),fileId=id();
    const ack=waitAck(fileId,60000);
    conn.send({type:'file-start',id:fileId,name:cleanName(f.name),size:f.size,mime:f.type||'application/octet-stream',sha256:hash});
    let offset=0,seq=0;
    while(offset<buffer.byteLength){
      if(!ready())throw new Error('Disconnected');
      await waitBackpressure();
      const chunk=buffer.slice(offset,offset+CHUNK);
      conn.send({type:'file-chunk',id:fileId,seq:seq++,data:chunk});
      offset+=chunk.byteLength;const pct=buffer.byteLength?Math.min(100,offset/buffer.byteLength*100):100;$('sendProgress').value=pct;$('sendProgressText').textContent='Sending… '+Math.floor(pct)+'%';
    }
    conn.send({type:'file-end',id:fileId});await ack;toast('File delivered and verified');
  }catch(e){toast(e.message||'File sending failed')}
  sending=false;$('sendProgressWrap').hidden=true;setEnabled();
}
async function sendSimple(kind){
  if(sending)return;
  sending=true;setEnabled();
  try{
    if(kind==='text'){
      const v=$('textInput').value.trim();if(!v)throw new Error('Enter text');
      if(v.length>MAX_TEXT)throw new Error('Text is too long');
      await sendConfirmed({type:'text',value:v});$('textInput').value='';toast('Text delivered');
    }else{
      const v=$('passInput').value,label=$('passLabel').value.trim();
      if(!v)throw new Error('Enter password');
      await sendConfirmed({type:'password',label,value:v});
      $('passInput').value='';$('passInput').type='password';$('showPass').textContent='Show';toast('Password delivered');
    }
  }catch(e){toast(e.message||'Sending failed')}
  sending=false;setEnabled();
}
document.querySelectorAll('.sectionTab').forEach(btn=>btn.onclick=()=>{showSection(btn.dataset.target);$(btn.dataset.target).scrollIntoView({behavior:'smooth',block:'start'})});
document.querySelectorAll('.typeBtn').forEach(btn=>btn.onclick=()=>{
  document.querySelectorAll('.typeBtn').forEach(b=>{b.classList.toggle('active',b===btn);b.setAttribute('aria-selected',b===btn?'true':'false')});
  document.querySelectorAll('.sendPanel').forEach(panel=>panel.hidden=panel.id!==btn.dataset.panel);
});
$('pasteText').onclick=async()=>{
  try{const t=await navigator.clipboard.readText();if(!t){toast('Clipboard is empty');return}$('textInput').value=t.slice(0,MAX_TEXT);toast('Pasted')}
  catch(e){toast('Paste not allowed. Long press and paste.');$('textInput').focus()}
};
$('clearClipboard').onclick=async()=>{
  try{await navigator.clipboard.writeText('');toast('Clipboard cleared');$('safetyBar').hidden=true}
  catch(e){toast('Could not clear clipboard')}
};
const dropZone=$('dropZone');
['dragenter','dragover'].forEach(ev=>dropZone.addEventListener(ev,e=>{e.preventDefault();dropZone.classList.add('drag')}));
['dragleave','drop'].forEach(ev=>dropZone.addEventListener(ev,e=>{e.preventDefault();dropZone.classList.remove('drag')}));
dropZone.addEventListener('drop',e=>{
  const f=e.dataTransfer&&e.dataTransfer.files&&e.dataTransfer.files[0];if(!f)return;
  try{const dt=new DataTransfer();dt.items.add(f);$('fileInput').files=dt.files;$('fileInput').dispatchEvent(new Event('change'))}
  catch(_){toast('Drop not supported. Choose file below.')}
});
$('modeCreate').onclick=()=>{if(selectedMode==='create'&&peer)return;showMode('create');createRoom()};
$('modeJoin').onclick=()=>{if(selectedMode==='join'&&!peer){$('joinCode').focus();return}if(peer&&!approved){resetPeer(true);room='';$('roomBox').hidden=true;$('createBtn').hidden=false;setStatus('Not connected')}showMode('join');setTimeout(()=>$('joinCode').focus(),50)};
$('createBtn').onclick=()=>createRoom();
$('joinBtn').onclick=()=>joinRoom();
$('joinCode').addEventListener('input',e=>e.target.value=cleanCode(e.target.value));
$('joinCode').addEventListener('keydown',e=>{if(e.key==='Enter')joinRoom()});
$('copyCode').onclick=()=>room&&copyText(room,'Code copied');
$('copyLink').onclick=()=>room&&copyText(roomLink(),'Link copied');
$('shareBtn').onclick=async()=>{
  if(!room)return;
  if(navigator.share){try{await navigator.share({title:'Sharely',text:'Join my Sharely room: '+room,url:roomLink()})}catch(e){}}
  else copyText(roomLink(),'Link copied');
};
$('approveBtn').onclick=()=>{if(pending)acceptConnection(pending)};
$('rejectBtn').onclick=()=>rejectPending();
$('disconnectBtn').onclick=()=>disconnect();
$('sendText').onclick=()=>sendSimple('text');
$('showPass').onclick=()=>{const i=$('passInput');i.type=i.type==='password'?'text':'password';$('showPass').textContent=i.type==='password'?'Show':'Hide'};
$('sendPass').onclick=()=>sendSimple('password');
$('fileInput').onchange=()=>{
  const f=$('fileInput').files[0],info=$('fileInfo');
  if(!f){info.hidden=true;info.classList.remove('tooLarge');return}
  $('fileName').textContent=cleanName(f.name);
  $('fileMeta').textContent=formatSize(f.size)+(f.size>MAX_FILE?' · Too large, maximum 50 MB':' · Ready to send');
  info.classList.toggle('tooLarge',f.size>MAX_FILE);info.hidden=false;
};
$('removeFile').onclick=()=>{$('fileInput').value='';$('fileInput').dispatchEvent(new Event('change'))};
$('sendFile').onclick=sendFile;
$('clearBtn').onclick=()=>{
  document.querySelectorAll('#received .item').forEach(x=>x._hidePassword&&x._hidePassword());
  blobUrls.forEach(u=>URL.revokeObjectURL(u));blobUrls.clear();
  $('received').innerHTML='<p class="muted" id="emptyReceived">Nothing received yet.</p>';
};
document.addEventListener('visibilitychange',()=>{
  if(document.hidden)document.querySelectorAll('#received .item').forEach(x=>x._hidePassword&&x._hidePassword());
});
window.addEventListener('beforeunload',()=>{try{if(conn&&conn.open)conn.send({type:'bye'})}catch(e){}});
const q=new URLSearchParams(location.search).get('room');
if(q){showMode('join');$('joinCode').value=cleanCode(q);if(cleanCode(q).length===5)joinRoom(q)}
setEnabled();
if('serviceWorker' in navigator)navigator.serviceWorker.register('sw.js').catch(()=>{});
