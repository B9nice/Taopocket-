let miner={status:'RUNNING',score:92,uptime:'99.1%'};
function twiml(msg){return `<?xml version="1.0" encoding="UTF-8"?><Response><Message>${msg}</Message></Response>`}
export default async function handler(req,res){
 let body=req.body||{}; if(typeof body==='string'){body=Object.fromEntries(new URLSearchParams(body))}
 const text=(body.Body||req.query?.Body||'HELP').trim().toUpperCase();
 let msg;
 if(text.includes('RESTART')){miner.status='RUNNING';msg='✅ TaoPocket: Miner restarted. Status: RUNNING. Score 92. (Demo miner, testnet simulation)'}
 else if(text.includes('STATUS')){msg=`⛏️ TaoPocket miner: ${miner.status}. Score ${miner.score}. Uptime ${miner.uptime}. Reply RESTART or HELP.`}
 else if(text.includes('STOP')){miner.status='STOPPED';msg='⚠️ TaoPocket: Miner stopped. Reply RESTART to restart it.'}
 else msg='TaoPocket commands: STATUS = check miner, RESTART = restart miner, STOP = simulate stop, HELP = this message.';
 res.setHeader('Content-Type','text/xml');res.status(200).send(twiml(msg));
}
