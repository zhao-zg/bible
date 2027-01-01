(function(root){'use strict';function toNum(v,d){var n=Number(v);return isFinite(n)?n:d;}
function sponsorWindowOpen(schedule,nowMs){if(!schedule||typeof schedule!=='object'||schedule.enabled!==true)return true;var tzOffset=toNum(schedule.timezone_offset,8);var now=new Date(toNum(nowMs,Date.now())+tzOffset*3600000);var day=now.getUTCDay();var hour=now.getUTCHours();var days=schedule.allow_days;if(Array.isArray(days)&&days.length){var dayOk=false;for(var i=0;i<days.length;i++){if(toNum(days[i],-1)===day){dayOk=true;break;}}
if(!dayOk)return false;}
var start=toNum(schedule.allow_start,0);var end=toNum(schedule.allow_end,24);var daily=schedule.daily_schedule;if(daily&&typeof daily==='object'){var entry=daily[day];if(entry&&typeof entry==='object'){start=toNum(entry.start,start);end=toNum(entry.end,end);}}
if(start===end)return false;if(start<end)return hour>=start&&hour<end;return hour>=start||hour<end;}
function sponsorScheduleOf(cfg){if(!cfg||typeof cfg!=='object')return null;return cfg.sponsorSchedule||cfg.sponsor_schedule||null;}
root.CX=root.CX||{};root.CX.sponsorWindowOpen=sponsorWindowOpen;root.CX.sponsorScheduleOf=sponsorScheduleOf;})(typeof window!=='undefined'?window:this);