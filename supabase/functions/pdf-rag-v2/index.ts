import {generate} from './handler.ts';
export {generate};
// Runtime entry is also importable in Node for deterministic HTTP contract tests.
type Runtime = {env:{toObject():Record<string,string>};serve(handler:(request:Request)=>Promise<Response>):void};
const runtime = (globalThis as unknown as {Deno?:Runtime}).Deno;
if(runtime) runtime.serve(req=>generate(req,runtime.env.toObject()));
