export function checkShareOrigin(location:URL,production:boolean){
  if(production && (location.protocol!=='https:' || /(^|\.)localhost$|^127\.|^0\.0\.0\.0$|^\[::1\]$/.test(location.hostname)))
    throw new Error('Open the deployed StudyMate site to share.');
}

export function shareUrl(token:string,location:URL,production:boolean){
  checkShareOrigin(location,production);
  if(!/^[a-f0-9]{64}$/.test(token)) throw new Error('Invalid link.');
  return location.origin+'/#/pdf-share/'+token;
}
