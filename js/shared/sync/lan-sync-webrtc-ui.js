(function(win){'use strict';var host=win.CX&&win.CX.syncConfig?(win.CX.sync=win.CX.sync||{}):(win.BK=win.BK||{});var _scanVideo=null;var _scanStream=null;var _scanRaf=0;var _scanErrorCb=null;var _scanCanvas=null;var _scanCtx=null;var _scanDialog=null;var _scanErrorNotified=false;var _scanSucceeded=false;function _closeScanDialog(){if(_scanDialog){try{_scanDialog.close();}catch(e){}
_scanDialog=null;}}
function scanQR(onSuccess,onError){if(_scanDialog)return Promise.reject(new Error('扫码遮罩已打开，请先关闭'));_scanErrorNotified=false;_scanSucceeded=false;function _failOnce(err){if(!_scanErrorNotified){_scanErrorNotified=true;if(onError){try{onError(err);}catch(e){}}}
return onError?Promise.resolve({stop:stopScan}):Promise.reject(err);}
if(!win.navigator||!win.navigator.mediaDevices||!win.navigator.mediaDevices.getUserMedia){return _failOnce(new Error('当前环境不支持摄像头（需 HTTPS 或 localhost）'));}
if(typeof win.jsQR!=='function'){return _failOnce(new Error('扫码库未加载（jsQR）'));}
_scanErrorCb=onError||null;_scanRaf=0;var tip='正在打开摄像头...';if(!host.openDialog)return _failOnce(new Error('弹窗系统未就绪，请粘贴信令文本'));_scanDialog=host.openDialog({id:'bk-scan-dialog',className:'bk-dialog-mask bk-scan-dialog',html:'<div class="bk-scan-dialog-box">'+'<div class="bk-scan-dialog-title">扫码</div>'+'<div class="bk-scan-dialog-video-wrap"><video playsinline muted autoplay></video>'+'<div class="bk-scan-dialog-tip">'+tip+'</div></div>'+'<button class="bk-scan-dialog-cancel">取消</button>'+'</div>',onClose:function(){stopScan();if(!_scanErrorNotified&&!_scanSucceeded){_scanErrorNotified=true;if(_scanErrorCb){try{_scanErrorCb(new Error('已取消扫码'));}catch(e){}}}
_scanDialog=null;}});if(!_scanDialog){return _failOnce(new Error('扫码遮罩已打开，请先关闭'));}
var cancelBtn=_scanDialog.mask.querySelector('.bk-scan-dialog-cancel');if(cancelBtn)cancelBtn.addEventListener('click',function(){_closeScanDialog();});var dialog=_scanDialog;return win.navigator.mediaDevices.getUserMedia({video:{facingMode:'environment'},audio:false}).then(function(stream){if(_scanDialog!==dialog){stream.getTracks().forEach(function(track){track.stop();});return{stop:function(){}};}
_scanStream=stream;var video=_scanDialog?_scanDialog.mask.querySelector('video'):null;if(!video){stopScan();return{stop:stopScan};}
video.srcObject=stream;video.muted=true;var p=video.play();if(p&&typeof p.catch==='function'){p.catch(function(){});}
_scanVideo=video;var tipEl=_scanDialog&&_scanDialog.mask.querySelector('.bk-scan-dialog-tip');if(tipEl)tipEl.textContent='将二维码放入框内，自动识别';_scanCanvas=document.createElement('canvas');_scanCanvas.width=640;_scanCanvas.height=640;_scanCtx=_scanCanvas.getContext('2d');var keepScanning=true;function tick(){if(!keepScanning||!_scanVideo||_scanVideo.readyState<2){if(!keepScanning)return;_scanRaf=requestAnimationFrame(tick);return;}
try{var w=_scanVideo.videoWidth;var h=_scanVideo.videoHeight;if(w&&h){var side=Math.min(w,h);_scanCtx.drawImage(_scanVideo,(w-side)/2,(h-side)/2,side,side,0,0,640,640);var imageData=_scanCtx.getImageData(0,0,640,640);var code=win.jsQR(imageData.data,imageData.width,imageData.height);if(code&&code.data){keepScanning=false;_scanSucceeded=true;stopScan();_closeScanDialog();if(onSuccess)onSuccess(code.data);return;}}}catch(e){}
_scanRaf=requestAnimationFrame(tick);}
_scanRaf=requestAnimationFrame(tick);return{stop:stopScan};}).catch(function(err){if(_scanDialog!==dialog)return{stop:function(){}};var result=_failOnce(err);_closeScanDialog();return result;});}
function stopScan(){if(_scanRaf){cancelAnimationFrame(_scanRaf);_scanRaf=0;}
if(_scanStream){try{_scanStream.getTracks().forEach(function(t){t.stop();});}catch(e){}
_scanStream=null;}
if(_scanVideo){try{_scanVideo.srcObject=null;}catch(e){}
_scanVideo=null;}
_scanCanvas=null;_scanCtx=null;}
function stopScanning(){_closeScanDialog();stopScan();return Promise.resolve();}
function renderSignalQr(signalText,label){var html='<div class="lan-sync-wrtc-qr">';try{var qr=win.qrcode(0,signalText.length>640?'L':'M');qr.addData(signalText);qr.make();if(label)html+='<div class="lan-sync-wrtc-qr-label">'+_escapeAttr(label)+'</div>';html+=qr.createSvgTag({cellSize:4,margin:16,scalable:true});}catch(e){html+='<div class="lan-sync-wrtc-qr-label">无法生成二维码，请复制信令文本给对方</div>';}
return html+'</div><div class="lan-sync-wrtc-copy"><button class="lan-sync-btn-copy" data-text="'+
_escapeAttr(signalText)+'">复制信令文本</button></div>';}
function _escapeAttr(s){return s.replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/</g,'&lt;').replace(/>/g,'&gt;');}
host.LanSyncWebRTCUI={scanQR:scanQR,stopScan:stopScanning,renderSignalQr:renderSignalQr};})(window);