import { expect,it } from "vitest";
import { communityImageUrl,isCommunityQrExpired,isCommunityTimestamp,nextCommunityExpiry,validateCommunityConfig } from "../node/community-invite/community-config.js";
const HASH_A="a".repeat(64),HASH_B="b".repeat(64);
const valid={schemaVersion:1,wechat:{contactId:"LoomAgent",qr:{imagePath:`images/${HASH_A}.png`,expiresAt:"2026-09-30T00:00:00+08:00"}},qq:{groupNumber:"555000111",qr:{imagePath:`images/${HASH_B}.jpg`,expiresAt:null}}};
it("accepts a complete valid config",()=>{
 const result=validateCommunityConfig(valid);expect(result).toEqual({ok:true,config:valid});
});
it("preserves the WeChat contact QR kind and rejects unsupported kinds",()=>{
 const config={...valid,wechat:{...valid.wechat,qr:{...valid.wechat.qr,kind:'contact',expiresAt:null}}};
 expect(validateCommunityConfig(config)).toEqual({ok:true,config});
 expect(validateCommunityConfig({...config,wechat:{...config.wechat,qr:{...config.wechat.qr,kind:'invite'}}}).ok).toBe(false);
});
it("accepts qr:null and expiresAt:null",()=>{
 const result=validateCommunityConfig({schemaVersion:1,wechat:{contactId:"LoomAgent",qr:null},qq:{groupNumber:"555000111",qr:null}});expect(result.ok).toBe(true);
});
it("rejects unsupported schema versions",()=>{
 for(const schemaVersion of[2,"1",0,null])expect(validateCommunityConfig({...valid,schemaVersion}).ok).toBe(false);
});
it("rejects illegal dates and dates without timezone",()=>{
 const config=(expiresAt:unknown)=>({...valid,wechat:{contactId:"LoomAgent",qr:{imagePath:`images/${HASH_A}.png`,expiresAt}}});
 for(const expiresAt of["2026-02-30T00:00:00Z","2026-02-29T00:00:00Z","2026-04-31T00:00:00Z","2026-01-01T24:00:00Z","2026-09-30","2026-09-30 10:00:00","2026-09-30T25:00:00+08:00","2026-13-01T00:00:00Z","soon",0])expect(validateCommunityConfig(config(expiresAt)).ok).toBe(false);
 expect(isCommunityTimestamp("2028-02-29T00:00:00Z")).toBe(true);
 expect(isCommunityTimestamp("2026-09-30T00:00:00+08:00")).toBe(true);expect(isCommunityTimestamp("2026-09-30T00:00:00")).toBe(false);
});
it("rejects illegal image paths",()=>{
 const config=(imagePath:unknown)=>({...valid,wechat:{contactId:"LoomAgent",qr:{imagePath,expiresAt:null}}});
 for(const imagePath of[`images/${HASH_A.toUpperCase()}.png`,`images/${"a".repeat(63)}.png`,`images/${HASH_A}.gif`,`../${HASH_A}.png`,`https://example.com/images/${HASH_A}.png`,`images/${HASH_A}.png?x=1`,HASH_A])expect(validateCommunityConfig(config(imagePath)).ok).toBe(false);
});
it("requires string contacts and digit group numbers",()=>{
 expect(validateCommunityConfig({...valid,wechat:{contactId:" ",qr:null}}).ok).toBe(false);
 expect(validateCommunityConfig({...valid,qq:{groupNumber:555000111 as unknown as string,qr:null}}).ok).toBe(false);
 expect(validateCommunityConfig({...valid,qq:{groupNumber:"1009a",qr:null}}).ok).toBe(false);
});
it("treats now >= expiresAt as expired",()=>{
 const qr={imagePath:`images/${HASH_A}.png`,expiresAt:"2026-09-30T00:00:00+08:00"};
 expect(isCommunityQrExpired(qr,Date.parse("2026-09-29T23:59:59+08:00"))).toBe(false);
 expect(isCommunityQrExpired(qr,Date.parse("2026-09-30T00:00:00+08:00"))).toBe(true);
 expect(isCommunityQrExpired({imagePath:qr.imagePath,expiresAt:null},Date.now())).toBe(false);
});
it("schedules the earliest upcoming expiry",()=>{
 const result=validateCommunityConfig(valid);if(!result.ok)throw new Error("fixture invalid");
 const before=Date.parse("2026-09-01T00:00:00+08:00"),after=Date.parse("2026-10-01T00:00:00+08:00");
 expect(nextCommunityExpiry(result.config,before)).toBe(Date.parse("2026-09-30T00:00:00+08:00"));
 expect(nextCommunityExpiry(result.config,after)).toBe(null);
});
it("resolves image paths against the config URL",()=>{
 const result=validateCommunityConfig(valid);if(!result.ok)throw new Error("fixture invalid");
 expect(communityImageUrl("https://api.example.com/community/config.json",result.config.wechat.qr!)).toBe(`https://api.example.com/community/images/${HASH_A}.png`);
});
it('preserves optional Discord configuration and rejects unsafe invite links',()=>{
 const discord={inviteUrl:'https://discord.gg/example',qr:{imagePath:`images/${HASH_B}.png`,expiresAt:null}};
 expect(validateCommunityConfig({...valid,discord})).toEqual({ok:true,config:{...valid,discord}});
 for(const inviteUrl of ['javascript:alert(1)','https://discord.gg.evil.test/example','http://discord.gg/example','https://example.com','https://discord.com/not-an-invite'])expect(validateCommunityConfig({...valid,discord:{...discord,inviteUrl}}).ok).toBe(false);
 expect(validateCommunityConfig({...valid,discord:{...discord,inviteUrl:'https://discord.com/invite/example'}}).ok).toBe(true);
});
it('validates a QQ-first layout and resolves the international Discord card',()=>{
 const discord={inviteUrl:'https://discord.gg/example',qr:{imagePath:`images/${HASH_A}.png`,expiresAt:null}};
 const layout={...valid,primaryGroup:'qq',wechat:{contactId:'PrimaryContact',alternateContactId:'SecondContact',qr:null}};
 expect(validateCommunityConfig({...layout,international:{discord}})).toEqual({ok:true,config:{...layout,discord}});
 for(const fields of [{primaryGroup:'unknown'},{international:{discord:null}},{international:{discord},discord},{wechat:{...layout.wechat,alternateContactId:' '}}])
  expect(validateCommunityConfig({...layout,...fields}).ok).toBe(false);
});
