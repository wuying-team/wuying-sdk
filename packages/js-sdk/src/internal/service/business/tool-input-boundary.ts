/** APP gateway_tool_input::JsonInputBoundary. JSON.parse remains the validator;
 * this scanner only avoids reparsing every unfinished structured prefix. */
export class ToolInputBoundary {
  private started=false;
  private scalar=false;
  private depth=0;
  private quoted=false;
  private escaped=false;
  private complete=false;
  push(delta:string):boolean {
    const wasComplete=this.complete;
    for(const char of delta){
      if(!this.started){if(/[\t\n\r ]/.test(char))continue;this.started=true;this.scalar=!['{','[','"'].includes(char);}
      if(this.scalar)continue;
      if(this.quoted){if(this.escaped)this.escaped=false;else if(char==='\\')this.escaped=true;else if(char==='"'){this.quoted=false;if(this.depth===0)this.complete=true;}}
      else if(char==='"')this.quoted=true;
      else if(char==='{'||char==='[')this.depth++;
      else if(char==='}'||char===']'){this.depth=Math.max(0,this.depth-1);if(this.depth===0)this.complete=true;}
    }
    return this.scalar||this.complete&&!wasComplete;
  }
}
