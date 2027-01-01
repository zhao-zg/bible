(function(){'use strict';function getDict(){return window.CX_SCRIPTURES_DATA||{};}
function escapeHtml(str){return str.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');}
function renderContainer(container){if(!container)return;if(container.dataset.rendered)return;container.dataset.rendered='1';var refs=(container.dataset.refs||'').trim();if(!refs)return;var dict=getDict();var html=refs.split(',').map(function(ref){ref=ref.trim();var text=dict[ref];if(text){return'<div class="verse-line">'+escapeHtml(text)+'</div>';}
return'<div class="verse-line verse-line--missing">'+escapeHtml(ref)+'</div>';}).join('');container.innerHTML=html;}
window.CXBibleDict={renderContainer:renderContainer};})();