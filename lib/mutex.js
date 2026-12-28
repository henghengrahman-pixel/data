'use strict';
function mutex(){let tail=Promise.resolve();return async fn=>{const before=tail;let unlock;tail=new Promise(r=>unlock=r);await before;try{return await fn()}finally{unlock()}}}
module.exports={mutex};
