import {parentPort, workerData} from 'node:worker_threads';
import {scanDrawingCatalog} from './drawing-catalog.mjs';
import {buildDrawingIndexes, renderDrawingPreview} from './drawing-images.mjs';

try {
  const {job, args} = workerData;
  const result = job === 'scan'
    ? await buildDrawingIndexes(await scanDrawingCatalog(args.root, args.now), args.preferred)
    : await renderDrawingPreview(args);
  parentPort.postMessage({result, memory: process.memoryUsage()});
} catch (error) {
  const code = error.message.startsWith('圖面索引需要') ? 'FONT' : error.message.includes('暫存上限') ? 'LIMIT' : 'FAILED';
  parentPort.postMessage({code});
}
