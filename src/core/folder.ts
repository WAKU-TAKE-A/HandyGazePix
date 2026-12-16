export interface FolderEntry{path:string;size:number;modified:number}
export class FolderCursor{
 private consumed=new Set<string>();
 constructor(private order:'name'|'modified'='name'){}
 private key(e:FolderEntry){return `${e.path}\0${e.size}\0${e.modified}`}
 reset(){this.consumed.clear()}
 beginSession(entries:FolderEntry[]){if(entries.length&&entries.every(e=>this.consumed.has(this.key(e))))this.reset()}
 next(entries:FolderEntry[]):FolderEntry|null{const sorted=[...entries].sort((a,b)=>this.order==='name'?a.path.localeCompare(b.path):a.modified-b.modified||a.path.localeCompare(b.path));const found=sorted.find(e=>!this.consumed.has(this.key(e)));if(found)this.consumed.add(this.key(found));return found??null}
 remaining(entries:FolderEntry[]){return entries.filter(e=>!this.consumed.has(this.key(e))).length}
}
