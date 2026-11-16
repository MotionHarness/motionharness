/**
 * Shared community remote-config contract (schemaVersion 1). Pure module with
 * no browser or server dependencies: Studio and the maintenance scripts under
 * scripts/community/ validate configs with the exact same rules. Keep this
 * module free of imports so scripts can transpile it standalone with esbuild.
 * See docs/COMMUNITY_REMOTE_CONFIG_PLAN.md §4.
 */
export interface CommunityQr{
 imagePath:string;
 expiresAt:string|null;
}
type WechatQr=CommunityQr&{kind?:'group'|'contact'};
export interface CommunityConfig{
 schemaVersion:1;
 primaryGroup?:'wechat'|'qq';
 wechat:{contactId:string;alternateContactId?:string;qr:WechatQr|null};
 qq:{groupNumber:string;qr:CommunityQr|null};
 discord?:{inviteUrl:string;qr:CommunityQr|null};
}
export type CommunityConfigValidation={ok:true;config:CommunityConfig}|{ok:false;error:string};

const IMAGE_PATH=/^images\/[0-9a-f]{64}\.(png|jpg)$/;
const RFC3339=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

export function isCommunityImagePath(value:unknown):value is string{
 return typeof value==='string'&&IMAGE_PATH.test(value);
}
/** RFC 3339 timestamp with an explicit timezone offset; rejects naive dates. */
export function isCommunityTimestamp(value:unknown):value is string{
 if(typeof value!=='string'||!RFC3339.test(value))return false;
 const year=Number(value.slice(0,4)),month=Number(value.slice(5,7)),day=Number(value.slice(8,10));
 const leap=year%4===0&&(year%100!==0||year%400===0);
 const days=[31,leap?29:28,31,30,31,30,31,31,30,31,30,31];
 return month>=1&&month<=12&&day>=1&&day<=days[month-1]!
  &&Number(value.slice(11,13))<24&&Number(value.slice(14,16))<60&&Number(value.slice(17,19))<60
  &&!Number.isNaN(Date.parse(value));
}
function validateQr(value:unknown,field:string):CommunityQr|{error:string}{
 if(typeof value!=='object'||value===null||Array.isArray(value))return{error:`${field} must be an object or null`};
 const qr=value as Record<string,unknown>;
 if(!isCommunityImagePath(qr.imagePath))return{error:`${field}.imagePath must match images/<64 lowercase hex sha256>.png|jpg`};
 if(qr.expiresAt!==null&&!isCommunityTimestamp(qr.expiresAt))return{error:`${field}.expiresAt must be an RFC 3339 timestamp with timezone or null`};
 return{imagePath:qr.imagePath,expiresAt:qr.expiresAt};
}
export function isDiscordInviteUrl(value:unknown):value is string{
 if(typeof value!=='string')return false;
 return /^https:\/\/(?:discord\.gg\/[A-Za-z0-9-]+|discord\.com\/invite\/[A-Za-z0-9-]+)$/.test(value);
}
export function validateCommunityConfig(input:unknown):CommunityConfigValidation{
 if(typeof input!=='object'||input===null||Array.isArray(input))return{ok:false,error:'config must be an object'};
 const root=input as Record<string,unknown>;
 if(root.schemaVersion!==1)return{ok:false,error:`unsupported schemaVersion: ${String(root.schemaVersion)}`};
 const primaryGroup=root.primaryGroup;
 if(primaryGroup!==undefined&&primaryGroup!=='wechat'&&primaryGroup!=='qq')return{ok:false,error:'primaryGroup must be wechat or qq'};
 const wechat=root.wechat,qq=root.qq;
 if(typeof wechat!=='object'||wechat===null||Array.isArray(wechat))return{ok:false,error:'wechat must be an object'};
 if(typeof qq!=='object'||qq===null||Array.isArray(qq))return{ok:false,error:'qq must be an object'};
 const contactId=(wechat as Record<string,unknown>).contactId;
 if(typeof contactId!=='string'||contactId.trim()==='')return{ok:false,error:'wechat.contactId must be a non-empty string'};
 const alternateContactId=(wechat as Record<string,unknown>).alternateContactId;
 if(alternateContactId!==undefined&&(typeof alternateContactId!=='string'||alternateContactId.trim()===''))
  return{ok:false,error:'wechat.alternateContactId must be a non-empty string'};
 const groupNumber=(qq as Record<string,unknown>).groupNumber;
 if(typeof groupNumber!=='string'||!/^\d+$/.test(groupNumber))return{ok:false,error:'qq.groupNumber must be a non-empty digit string'};
 const wechatRaw=(wechat as Record<string,unknown>).qr;
 const wechatQr=wechatRaw===null?null:validateQr(wechatRaw,'wechat.qr');
 if(wechatQr!==null&&'error'in wechatQr)return{ok:false,error:wechatQr.error};
 const wechatKind=wechatQr===null?undefined:(wechatRaw as Record<string,unknown>).kind;
 if(wechatKind!==undefined&&wechatKind!=='group'&&wechatKind!=='contact')return{ok:false,error:'wechat.qr.kind must be group or contact'};
 const qqRaw=(qq as Record<string,unknown>).qr;
 const qqQr=qqRaw===null?null:validateQr(qqRaw,'qq.qr');
 if(qqQr!==null&&'error'in qqQr)return{ok:false,error:qqQr.error};
 // Old clients select the QQ card only if the legacy top-level Discord field is absent.
 const international=root.international;
 if(international!==undefined&&(typeof international!=='object'||international===null||Array.isArray(international)))
  return{ok:false,error:'international must be an object'};
 const internationalDiscord=(international as Record<string,unknown>|undefined)?.discord;
 if(root.discord!==undefined&&internationalDiscord!==undefined)
  return{ok:false,error:'use only one of discord or international.discord'};
 const discordInput=internationalDiscord??root.discord;
 let discord:CommunityConfig['discord'];
 if(internationalDiscord!==undefined||root.discord!==undefined){
  if(typeof discordInput!=='object'||discordInput===null||Array.isArray(discordInput))return{ok:false,error:'discord must be an object'};
  const value=discordInput as Record<string,unknown>;
  if(!isDiscordInviteUrl(value.inviteUrl))return{ok:false,error:'discord.inviteUrl must be an HTTPS Discord invite'};
  const qr=value.qr===null?null:validateQr(value.qr,'discord.qr');
  if(qr!==null&&'error'in qr)return{ok:false,error:qr.error};
  discord={inviteUrl:value.inviteUrl,qr};
 }
 return{ok:true,config:{
  schemaVersion:1,...(primaryGroup?{primaryGroup}:{}),
  wechat:{contactId,...(alternateContactId?{alternateContactId}:{}),qr:wechatQr&&wechatKind?{...wechatQr,kind:wechatKind}:wechatQr},
  qq:{groupNumber,qr:qqQr},...(discord?{discord}:{}),
 }};
}
/** Wall-clock expiry: `now >= expiresAt` means expired. `null` never expires. */
export function isCommunityQrExpired(qr:CommunityQr,now:number):boolean{
 return qr.expiresAt!==null&&now>=Date.parse(qr.expiresAt);
}
/** Earliest upcoming expiry across both groups (epoch ms), or null. Used to schedule re-checks. */
export function nextCommunityExpiry(config:CommunityConfig,now:number):number|null{
 const times=[config.wechat.qr,config.qq.qr,config.discord?.qr??null]
  .map(qr=>qr?.expiresAt===null||qr===null?null:Date.parse(qr.expiresAt))
  .filter((time):time is number=>time!==null&&time>now);
 return times.length===0?null:Math.min(...times);
}
/** Resolve a config-relative image path against the config service URL. */
export function communityImageUrl(configUrl:string,qr:CommunityQr):string{
 return new URL(qr.imagePath,configUrl).toString();
}
