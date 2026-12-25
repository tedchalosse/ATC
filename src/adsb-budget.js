'use strict';
// A single local day/count, no received aircraft data or user location.
// Persist reservations BEFORE an API call so restarts cannot restore quota.
const fs=require('node:fs'),path=require('node:path');
function makeAdsbBudgetStore(file){
  return {
    load(day){
      let raw;
      try{raw=fs.readFileSync(file(),'utf8');}catch(e){if(e.code==='ENOENT')return 0;throw e;}
      const b=JSON.parse(raw);
      if(!Number.isInteger(b?.day)||b.day<0||b.day>day||!Number.isInteger(b.used)||b.used<0||b.used>400)throw Error('invalid ADS-B budget');
      return b.day===day?b.used:0;
    },
    save(day,used){
      if(!Number.isInteger(day)||day<0||!Number.isInteger(used)||used<1||used>400)throw Error('invalid ADS-B reservation');
      const target=file(),tmp=target+'.tmp';
      fs.mkdirSync(path.dirname(target),{recursive:true});
      // Same volume atomic replacement. No secrets or raw observations stored.
      fs.writeFileSync(tmp,JSON.stringify({day,used}),{mode:0o600});
      fs.renameSync(tmp,target);
    }
  };
}
module.exports={makeAdsbBudgetStore};
