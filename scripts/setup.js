const args=process.argv.slice(2);
if(args.length===1&&args[0]==='--local'){
  const {local}=await import('./local.js');
  await local();
}else{
  const {plan}=await import('./setup-plan.js');
  await plan(args);
}
