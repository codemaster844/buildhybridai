/**
 * The team-laptop sheets load on demand: most visits never open them (the JS budget is tight). With them
 * comes the files' format, a chunk of its own the sheets never import statically, so that a retry after
 * a failed fetch can ask for each file again (src/app/lazyChunk.ts).
 */
import { lazyChunk, teamAssessChunk } from '../app/lazyChunk';

const sheets = lazyChunk('TeamLaptop', () => import('./TeamLaptop'));
export const loadTeamLaptop = () => Promise.all([sheets.load(), teamAssessChunk.load()]).then(([m]) => m);
/** The team-laptop sheets once loaded (a watched folder's status shows only then). */
export const teamLaptopLoaded = sheets.loaded;
