/** Media preparation can fail inside authored code; these are the host's missing-original diagnostics. */
export function isMissingMedia(diagnostic:string){
 return /(?:^|:\s*)(?:Original unavailable:|Original asset is unavailable for export\b|素材原件不可用[:：]|导出所需的素材原件不可用)/i.test(diagnostic);
}

/** Media loader errors name the original before the HTTP status. */
export function missingMediaName(diagnostic:string){
 return /(?:^|:\s*)(?:Original unavailable:|素材原件不可用[:：])[ \t]*([^\r\n]+?)[ \t]*[（(]\d{3}[)）](?:\r?$)/im.exec(diagnostic)?.[1].trim();
}
