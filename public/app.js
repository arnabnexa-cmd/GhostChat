const socket = io();
const $ = (id) => document.getElementById(id);
const screens = ["home","invite","scanner","waiting","chat","ended","owner"];
let roomId = null, roomKey = null, role = null, requestId = null, scanner = null;
let photoObjectUrl = null, currentPhoto = null;

function show(id) { screens.forEach(s => $(s).classList.toggle("hidden", s !== id)); }
function randomBytes(n) { const a = new Uint8Array(n); crypto.getRandomValues(a); return a; }
function b64(bytes) { let s=""; bytes.forEach(x=>s+=String.fromCharCode(x)); return btoa(s).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,""); }
function unb64(s) { s=s.replace(/-/g,"+").replace(/_/g,"/"); while(s.length%4)s+="="; return Uint8Array.from(atob(s),c=>c.charCodeAt(0)); }
async function encryptBytes(bytes) {
  const iv=randomBytes(12), key=await crypto.subtle.importKey("raw",roomKey,"AES-GCM",false,["encrypt"]);
  const cipher=await crypto.subtle.encrypt({name:"AES-GCM",iv},key,bytes);
  return {ciphertext:b64(new Uint8Array(cipher)),iv:b64(iv)};
}
async function decryptBytes(ciphertext,iv) {
  const key=await crypto.subtle.importKey("raw",roomKey,"AES-GCM",false,["decrypt"]);
  return new Uint8Array(await crypto.subtle.decrypt({name:"AES-GCM",iv:unb64(iv)},key,unb64(ciphertext)));
}
function invitationUrl() { return location.origin + "/?room=" + roomId + "#k=" + b64(roomKey); }
function parseInvite(value) {
  try {
    const u=new URL(value,location.origin), id=u.searchParams.get("room"), key=new URLSearchParams(u.hash.slice(1)).get("k");
    if(!id || !key || !/^[a-f0-9]{32}$/.test(id)) return null;
    return {id,key:unb64(key)};
  } catch { return null; }
}
function addBubble(text,mine=false) { const d=document.createElement("div"); d.className="bubble"+(mine?" mine":""); d.textContent=text; $("messages").appendChild(d); $("messages").scrollTop=$("messages").scrollHeight; }
function endChat() { if(photoObjectUrl) URL.revokeObjectURL(photoObjectUrl); photoObjectUrl=null; currentPhoto=null; roomId=null; roomKey=null; role=null; show("ended"); }
async function stopScanner(){if(scanner){try{await scanner.stop();}catch{} scanner.clear(); scanner=null;}}
async function startScanner(){
  show("scanner");
  if(!window.Html5Qrcode){return;}
  try{
    scanner=new Html5Qrcode("reader");
    await scanner.start({facingMode:"environment"},{fps:10,qrbox:{width:230,height:230}},
      async decoded=>{await stopScanner(); $("invite-link").value=decoded; await joinFromLink(decoded);},()=>{});
  }catch(e){$("reader").textContent="Camera unavailable. Paste the invitation link below.";}
}
async function joinFromLink(value){
  const parsed=parseInvite(value);
  if(!parsed){alert("That invitation link is invalid.");return;}
  roomId=parsed.id; roomKey=parsed.key; role="guest";
  socket.emit("join-request",{roomId},res=>{
    if(!res?.ok){alert(res?.error||"Could not request access.");roomId=null;roomKey=null;return;}
    show("waiting");
  });
}
$("generate").onclick = () => {
  if (!socket.connected) {
    alert("Connecting to server. Please try again.");
    return;
  }

  socket.emit("create-room", (res) => {
    if (!res?.ok) {
      alert(res?.error || "Service unavailable.");
      return;
    }

    roomId = res.roomId;
    roomKey = randomBytes(32);
    role = "host";

    const link = invitationUrl();

    $("invite-url").value = link;
    $("qr").innerHTML = "";

    $("share-link").onclick = async () => {
      try {
        if (navigator.share) {
          await navigator.share({
            title: "GhostChat Invitation",
            url: link
          });
        } else {
          await navigator.clipboard.writeText(link);
          alert("Invitation link copied!");
        }
      } catch (error) {
        if (error.name !== "AbortError") {
          alert("Copy the invitation link from the box.");
        }
      }
    };

    $("copy").onclick = () => {
      $("invite-url").select();
      navigator.clipboard.writeText(link);
    };

    if (typeof QRCode !== "undefined") {
      try {
        new QRCode($("qr"), {
          text: link,
          width: 240,
          height: 240
        });
      } catch (error) {
        console.error("QR error:", error);
      }
    }

    show("invite");
  });
};
$("scan").onclick=startScanner;
$("cancel-scan").onclick=async()=>{await stopScanner();show("home");};
$("join-link").onclick=()=>joinFromLink($("invite-link").value.trim());
socket.on("join-request",({requestId:id})=>{requestId=id;$("approval").classList.remove("hidden");$("host-status").textContent="Someone is requesting to join.";});
$("accept").onclick=()=>socket.emit("approve-guest",{requestId},res=>{if(res?.ok){$("approval").classList.add("hidden");show("chat");addBubble("A participant joined. Messages are end-to-end encrypted.");}});
$("reject").onclick=()=>socket.emit("reject-guest",{requestId},()=>{$("approval").classList.add("hidden");$("host-status").textContent="Request rejected.";});
socket.on("join-approved",()=>{show("chat");addBubble("You joined. Messages are end-to-end encrypted.");});
socket.on("join-rejected",()=>{alert("The host declined your request.");endChat();});
$("send-form").onsubmit=async e=>{
  e.preventDefault();const value=$("message").value.trim();if(!value)return;
  const payload=await encryptBytes(new TextEncoder().encode(value));
  socket.emit("chat-ciphertext",payload);addBubble(value,true);$("message").value="";
};
socket.on("chat-ciphertext",async payload=>{
  try{addBubble(new TextDecoder().decode(await decryptBytes(payload.ciphertext,payload.iv)));}catch{addBubble("[Unable to decrypt message]");}
});
$("photo").onchange=async e=>{
  const file=e.target.files[0];e.target.value="";
  if(!file)return;
  if(!["image/jpeg","image/png","image/webp"].includes(file.type)||file.size>2_500_000){alert("Choose a JPEG, PNG or WebP image under 2.5 MB.");return;}
  const encrypted=await encryptBytes(new Uint8Array(await file.arrayBuffer()));
  socket.emit("photo-ciphertext",{...encrypted,mime:file.type},res=>{if(!res?.ok)alert(res?.error||"Photo could not be sent.");else addBubble("View-once photo sent.",true);});
};
socket.on("photo-ciphertext",async payload=>{
  try{
    const bytes=await decryptBytes(payload.ciphertext,payload.iv);
    const blob=new Blob([bytes],{type:payload.mime});currentPhoto=URL.createObjectURL(blob);
    const wrap=document.createElement("div");wrap.className="bubble";
    const btn=document.createElement("button");btn.className="photo-open";btn.textContent="Open view-once photo";
    btn.onclick=()=>{
      btn.remove();
      const img=document.createElement("img");img.className="photo-card";img.src=currentPhoto;wrap.appendChild(img);
      setTimeout(()=>{img.remove();URL.revokeObjectURL(currentPhoto);currentPhoto=null;wrap.textContent="Photo expired after viewing.";},8000);
    };
    wrap.appendChild(btn);$("messages").appendChild(wrap);
  }catch{addBubble("[Photo could not be decrypted]");}
});
$("leave").onclick=()=>{socket.emit("leave-room");endChat();};
socket.on("room-ended",()=>endChat());
$("restart").onclick=()=>{history.replaceState(null,"",location.pathname);show("home");};
window.addEventListener("pagehide",()=>{if(roomId)socket.emit("leave-room");});
$("owner-link").onclick=()=>show("owner");
$("owner-login").onclick=()=>socket.emit("owner-auth",{pin:$("owner-pin").value},res=>{
  $("owner-status").textContent=res?.ok?(res.paused?"Service is paused.":"Dashboard unlocked."):"Authentication failed.";
  if(!res?.ok)return;
  $("shutdown").classList.remove("hidden");$("resume").classList.remove("hidden");
  $("alerts").innerHTML="";(res.alerts||[]).forEach(addAlert);
});
function addAlert(a){const d=document.createElement("div");d.className="alert";d.textContent=`${a.at} · ${a.type} · ${a.detail}`;$("alerts").prepend(d);}
socket.on("security-alert",addAlert);
$("shutdown").onclick=()=>socket.emit("owner-emergency-stop",{pin:$("owner-pin").value},res=>{$("owner-status").textContent=res?.ok?"Emergency shutdown activated.":"Action failed.";});
$("resume").onclick=()=>socket.emit("owner-resume",{pin:$("owner-pin").value},res=>{$("owner-status").textContent=res?.ok?"Service resumed.":"Action failed.";});

const params=new URLSearchParams(location.search);
if(params.has("room")){$("invite-link").value=location.href;show("scanner");joinFromLink(location.href);}
else show("home");