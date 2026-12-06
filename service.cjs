// Trusted local server adapter. Never expose engine/auth or provisioning to clients.
class Service {
 #engine; #auth;
 constructor(engine,auth){this.#engine=engine;this.#auth=auth}
 create(session,input){const {communityId,periodId,itemId,requestedCycle,consentedCycle=null,idempotencyKey,owner}=input;const actorId=this.#auth.authorize(session,'CREATE_OBLIGATION',communityId,owner);return this.#engine.executeObligationTransaction({actorId,communityId,periodId,itemId,requestedCycle,consentedCycle,idempotencyKey})}
 list(session,{communityId,periodId,owner}){const a=this.#auth.authorize(session,'READ_OWN',communityId,owner);return this.#engine.listOwn(communityId,periodId,a)}
 progress(session,{communityId,periodId,itemId,cycle,owner,from,to,marked,revision}){const a=this.#auth.authorize(session,'UPDATE_OWN',communityId,owner);if(this.#engine.isManaged(a))throw Error("MANAGED_ONLY");return this.#engine.updateProgress(communityId,periodId,itemId,cycle,a,{from,to,marked,revision})}

 requestCancel(session,{communityId,periodId,itemId,cycle,owner}){const a=this.#auth.authorize(session,"REQUEST_CANCEL",communityId,owner);return this.#engine.requestCancel(communityId,periodId,itemId,cycle,a)}
 approveCancel(session,{communityId,periodId,itemId,cycle,owner}){const a=this.#auth.authorize(session,"APPROVE_CANCEL",communityId,owner);return this.#engine.approveCancel(communityId,periodId,itemId,cycle,owner,a)}
 complete(session,{communityId,periodId,itemId,cycle,owner,revision}){const a=this.#auth.authorize(session,"UPDATE_OWN",communityId,owner);if(this.#engine.isManaged(a))throw Error("MANAGED_ONLY");return this.#engine.complete(communityId,periodId,itemId,cycle,a,revision)}
 publicStats({communityId,periodId}){return this.#engine.publicStats(communityId,periodId)}
 adminRegister(session,{communityId,owner,profile}){const admin=this.#auth.authorize(session,'REGISTER_MEMBER',communityId);return this.#engine.registerManaged(communityId,owner,profile,admin)}
 adminCommit(session,{communityId,periodId,itemId,owner,requestedCycle,consentedCycle=null,idempotencyKey}){this.#auth.authorize(session,'REGISTER_MEMBER',communityId);return this.#engine.executeObligationTransaction({actorId:owner,communityId,periodId,itemId,requestedCycle,consentedCycle,idempotencyKey})}
 adminProgress(session,{communityId,periodId,itemId,cycle,owner,from,to,marked,revision}){const admin=this.#auth.authorize(session,'UPDATE_MEMBER',communityId,owner);return this.#engine.updateProgress(communityId,periodId,itemId,cycle,owner,{from,to,marked,revision},admin)}
 adminTransfer(session,{communityId,periodId,itemId,cycle,owner,target,keep,revision}){const admin=this.#auth.authorize(session,'UPDATE_MEMBER',communityId,owner);return this.#engine.transfer(communityId,periodId,itemId,cycle,owner,target,keep,revision,admin)}
 adminReopen(session,{communityId,periodId,itemId,cycle,owner,confirmed,revision}){const admin=this.#auth.authorize(session,'UPDATE_MEMBER',communityId,owner);return this.#engine.reopen(communityId,periodId,itemId,cycle,owner,confirmed,revision,admin)}
 adminList(session,{communityId,periodId}){this.#auth.authorize(session,"READ_MEMBER",communityId);return this.#engine.adminList(communityId,periodId)}
 read(session,{communityId,periodId,itemId,cycle,owner,admin=false}){this.#auth.authorize(session,admin?'READ_MEMBER':'READ_OWN',communityId,owner);const r=this.#engine.getObligation(communityId,periodId,itemId,cycle);if(!r||r.actorId!==owner)throw Error('NOT_FOUND');return r}
}
module.exports={Service};
