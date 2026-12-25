// Finds all causes of the failure in a trace. usage: node bench/answers/slice.mjs <trace>
import { Investigation } from '../../dist/answer/questions.js';
import { openTrace } from '../../dist/trace/folder.js';

const { trace, explainer } = new Investigation(openTrace(process.argv[2]));
const { events, complete } = explainer.slice([trace.header.failures[0].event]);
console.log(events.size, complete);
