// node server/scripts/semester-archive.js freeze|build <semester id, e.g. 2026-fall>
// Run by the end-of-semester timers on the server (see server/lib/semesterArchive.js).
require('dotenv').config({ path: require('path').join(__dirname, '..', '..', '.env') });
const { withConnection } = require('../db');
const archive = require('../lib/semesterArchive');
const [mode, semesterId] = process.argv.slice(2);
(async () => {
    if (!['freeze', 'build'].includes(mode) || !semesterId) { console.error('usage: freeze|build <semester id>'); process.exit(2); }
    const out = await withConnection(c => (mode === 'freeze' ? archive.freeze(c, semesterId) : archive.build(c, semesterId)));
    console.log(mode, semesterId, JSON.stringify(out));
    process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
