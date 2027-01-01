(function(root){'use strict';var SPONSOR=root.CXSponsor=root.CXSponsor||{};function toInt(value,fallback){var n=parseInt(value,10);return isFinite(n)?n:fallback;}
function escapeHtml(value){return String(value==null?'':value).replace(/[&<>"']/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];});}
function createActiveTimeTracker(key){var start=null;function loadTotal(){try{return toInt(localStorage.getItem(key),0);}catch(e){return 0;}}
function saveTotal(ms){try{localStorage.setItem(key,String(ms));}catch(e){}}
function onVisible(){if(start===null)start=Date.now();}
function onHidden(){if(start===null)return;var added=Date.now()-start;start=null;saveTotal(loadTotal()+added);}
function getActiveMs(){var total=loadTotal();if(start!==null)total+=(Date.now()-start);return total;}
if(typeof document!=='undefined'){if(document.visibilityState!=='hidden')onVisible();document.addEventListener('visibilitychange',function(){if(document.hidden)onHidden();else onVisible();});window.addEventListener('pagehide',onHidden);window.addEventListener('beforeunload',onHidden);}
return{getActiveMs:getActiveMs,onVisible:onVisible,onHidden:onHidden};}
function probeFastest(urls,timeoutMs){return new Promise(function(resolve,reject){var settled=false;var failures=0;var timer=setTimeout(function(){if(settled)return;settled=true;reject(new Error('timeout'));},timeoutMs);urls.forEach(function(url){fetch(url,{method:'HEAD',cache:'no-cache'}).then(function(resp){if(settled)return;if(!resp.ok)throw new Error('http '+resp.status);settled=true;clearTimeout(timer);resolve(url);}).catch(function(){if(settled)return;failures+=1;if(failures>=urls.length){settled=true;clearTimeout(timer);reject(new Error('all unreachable'));}});});});}
function enabledOf(c){if(!c)return null;if(typeof c.sponsorEnabled==='boolean')return c.sponsorEnabled;if(typeof c.sponsor_enabled==='boolean')return c.sponsor_enabled;return null;}
function minutesOf(c){if(!c)return 0;var v=c.sponsorShowMinutes!==undefined?c.sponsorShowMinutes:c.sponsor_show_minutes;return toInt(v,0);}
function applySponsorConfig(servers,data){if(!servers||!data||typeof data!=='object')return null;var patch={};var enabled=enabledOf(data);if(enabled!==null)patch.sponsorEnabled=enabled;var minutes=data.sponsor_show_minutes!==undefined?data.sponsor_show_minutes:data.sponsorShowMinutes;if(typeof minutes==='number'&&isFinite(minutes))patch.sponsorShowMinutes=minutes;var images=data.sponsor_images||data.sponsorImages;if(images&&typeof images==='object')patch.sponsorImages=images;var links=Array.isArray(data.sponsor_links)?data.sponsor_links:(Array.isArray(data.sponsorLinks)?data.sponsorLinks:null);if(links)patch.sponsorLinks=links;var sched=data.sponsor_schedule||data.sponsorSchedule;if(sched&&typeof sched==='object')patch.sponsorSchedule=sched;if(!Object.keys(patch).length)return null;for(var k in patch)servers[k]=patch[k];if(patch.sponsorSchedule){console.log('[赞助] 服务器配置覆盖: sponsorSchedule enabled='+patch.sponsorSchedule.enabled);}
if(typeof patch.sponsorEnabled==='boolean'){console.log('[赞助] 服务器配置覆盖: sponsorEnabled='+patch.sponsorEnabled);}
return patch;}
function createSponsor(adapter){adapter=adapter||{};var cfgOf=adapter.servers||function(){return root.CX_SERVERS||{};};var entryDisplay=adapter.entryDisplay==null?'inline-flex':adapter.entryDisplay;var linkClass=adapter.linkClass||'cx-sponsor-link';var linksClass=adapter.linksClass||'cx-sponsor-links';var tracker=createActiveTimeTracker(adapter.activeKey||'sponsor_active_ms');var runtimeStarted=false;function cfg(){return cfgOf()||{};}
function schedule(){var c=cfg();if(typeof root.CX.sponsorScheduleOf==='function')return root.CX.sponsorScheduleOf(c);return c.sponsorSchedule||c.sponsor_schedule||null;}
function isOpen(nowMs){if(typeof root.CX.sponsorWindowOpen!=='function')return true;return root.CX.sponsorWindowOpen(schedule(),nowMs);}
function entryVisible(){if(enabledOf(cfg())===false)return false;if(!isOpen())return false;var minutes=minutesOf(cfg());if(!(minutes>0))return true;return tracker.getActiveMs()>=minutes*60000;}
function evaluate(){var el=document.getElementById(adapter.entryId||'');if(!el)return;if(!entryVisible()){el.style.display='none';el.dataset.probed='';return;}
if(adapter.onOpen&&!el.dataset.clickBound){el.dataset.clickBound='1';el.addEventListener('click',function(){if(!isOpen())return;adapter.onOpen();});}
if(el.dataset.probed)return;el.dataset.probed='1';el.style.display=entryDisplay;}
function start(){evaluate();if(runtimeStarted)return;runtimeStarted=true;document.addEventListener('visibilitychange',function(){if(!document.hidden)evaluate();});setInterval(function(){if(!isOpen()){var closeBtn=document.getElementById(adapter.closeId||'');if(closeBtn)closeBtn.click();}
evaluate();},60000);}
function linkGroups(){var list=cfg().sponsorLinks||cfg().sponsor_links||[];var groups=[];var indexByText={};for(var i=0;i<list.length;i++){var item=list[i]||{};if(!item.url)continue;var text=item.text||item.label||'外部链接';var key='$'+text;if(Object.prototype.hasOwnProperty.call(indexByText,key)){groups[indexByText[key]].urls.push(item.url);}else{indexByText[key]=groups.length;groups.push({text:text,urls:[item.url]});}}
return groups;}
function pickRandom(list){return list[Math.floor(Math.random()*list.length)];}
function links(){var groups=linkGroups();var out=[];for(var i=0;i<groups.length;i++){out.push({text:groups[i].text,url:pickRandom(groups[i].urls)});}
return out;}
function linksHtml(){var list=links();if(!list.length)return'';var rows='';for(var i=0;i<list.length;i++){rows+='<a class="'+linkClass+'" href="'+escapeHtml(list[i].url)+'" data-idx="'+i+'" target="_blank" rel="noopener noreferrer">'+
(typeof window.CX_ICON==='function'?window.CX_ICON('link'):'🔗')+' '+
escapeHtml(list[i].text)+'</a>';}
return'<div class="'+linksClass+'">'+rows+'</div>';}
function openLink(idx){var groups=linkGroups();if(!(idx>=0&&idx<groups.length))return;var group=groups[idx];var urls=[];for(var i=0;i<groups.length;i++){for(var j=0;j<groups[i].urls.length;j++){if(urls.indexOf(groups[i].urls[j])===-1)urls.push(groups[i].urls[j]);}}
var target=pickRandom(group.urls);if(urls.length===1){window.open(target,'_blank');return;}
for(var k=urls.length-1;k>0;k--){var r=Math.floor(Math.random()*(k+1));var tmp=urls[k];urls[k]=urls[r];urls[r]=tmp;}
var racer;if(typeof root.CX.raceFastest==='function'){racer=root.CX.raceFastest(urls,{fetchOptions:{method:'HEAD',cache:'no-cache'},timeout:5000,logPrefix:'[赞助链接]',validate:function(r){return r.ok;}});}else{racer=probeFastest(urls,5000);}
racer.then(function(result){window.open(typeof result==='string'?result:(result&&result.url)||target,'_blank');}).catch(function(){window.open(target,'_blank');});}
return{tracker:tracker,cfg:cfg,schedule:schedule,isOpen:isOpen,entryVisible:entryVisible,evaluate:evaluate,start:start,links:links,linksHtml:linksHtml,openLink:openLink};}
SPONSOR.applySponsorConfig=applySponsorConfig;SPONSOR.createActiveTimeTracker=createActiveTimeTracker;SPONSOR.createSponsor=createSponsor;SPONSOR.escapeHtml=escapeHtml;SPONSOR.probeFastest=probeFastest;})(typeof window!=='undefined'?window:this);