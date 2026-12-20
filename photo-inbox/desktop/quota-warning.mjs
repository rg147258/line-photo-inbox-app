export function quotaWarning({used,limit}){
 if(!Number.isFinite(used)||!Number.isFinite(limit)||limit<=0||used/limit<.8)return null;
 const ratio=used/limit,usedText=(used/1024**2).toFixed(1),limitText=(limit/1024**2).toFixed(0);
 return {level:ratio>=.95?'critical':'warning',text:`本機暫存已使用 ${usedText} MB，上限 ${limitText} MB。${ratio>=.95?'已接近上限，請立即處理失敗收件並確認存檔位置可用。':'空間快滿了，請查看失敗收件並確認存檔位置可用。'}`};
}
