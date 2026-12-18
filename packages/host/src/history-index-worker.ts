import {parentPort,workerData} from 'node:worker_threads';
import {SessionStore} from './chat-store.ts';

// Only materialize the disposable offsets here. The owner reopens them and
// checks the source identity before accepting any metadata.
const {dataDir,id}=workerData as {dataDir:string;id:string};
const store=new SessionStore(dataDir);
const record=await store.forDisplay(id);
parentPort?.postMessage(Boolean(record && store.displayIndex(record)));
