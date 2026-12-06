// Local UI controller: explicit selection and repeated conflict confirmation.
class Registration {
 #submit; #selection; #proposal=null; #busy=false; #done=false;
 constructor(submit){this.#submit=submit}
 select(input){if(this.#busy)throw Error('BUSY');this.#selection=structuredClone(input);this.#proposal=null;this.#done=false}
 get proposal(){return this.#proposal}
 async submit(consent=null){if(this.#busy||this.#done||!this.#selection)throw Error('INVALID_STATE');if(consent!==this.#proposal)throw Error('EXPLICIT_CONSENT_REQUIRED');this.#busy=true;try{const result=await this.#submit({...this.#selection,consentedCycle:consent});if(result.success){this.#done=true;this.#proposal=null}else if(['CYCLE_CONFLICT','CONSENTED_CYCLE_CONFLICT'].includes(result.status)&&Number.isSafeInteger(result.suggestedCycle)&&result.suggestedCycle>0){this.#proposal=result.suggestedCycle}else throw Error('INVALID_RESPONSE');return result}finally{this.#busy=false}}
}
module.exports={Registration};
