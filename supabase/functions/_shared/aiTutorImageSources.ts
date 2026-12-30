// Reputation hints. Provider endpoints still use exact host checks.
export const educationalHosts=['openstax.org','www.openstax.org','biology.libretexts.org',
  'chem.libretexts.org','phys.libretexts.org','eng.libretexts.org','courses.lumenlearning.com',
  'pressbooks.bccampus.ca','opentextbc.ca','www.usgs.gov','www.nasa.gov','science.nasa.gov'];
export function trustedSource(value:unknown,hosts=['commons.wikimedia.org',...educationalHosts]){
  if(typeof value!=='string'||value.length>2048)return '';
  try{
    const url=new URL(value);
    if(url.protocol!=='https:'||url.port||url.username||url.password||!hosts.includes(url.hostname))return '';
    return url.href;
  }catch{return ''}
}

// Syntax gate for discovery and outbound links. Server downloads must also
// resolve and pin a public destination before opening a connection.
export function publicSource(value:unknown){
  if(typeof value!=='string'||value.length>2048||/[\x00-\x20\\]/.test(value))return '';
  try{
    const u=new URL(value);
    if(u.protocol!=='https:'||u.username||u.password||u.port||
       !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(u.hostname)||
       /\.(?:localhost|local|internal|test|invalid|home|lan|arpa|onion)$/.test(u.hostname))return '';
    u.hash='';
    return u.href;
  }catch{return ''}
}
