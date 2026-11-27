// Focused regression tests for the prototype's triage, follow-up, and storage rules.
// Run: npm test
const fs = require("fs"),
  vm = require("vm"),
  assert = require("assert");
const node = () => ({
  innerHTML: "",
  style: {},
  classList: { toggle() {} },
  open: false,
  focus() {},
  querySelector() {
    return null;
  },
});
const nodes = new Map();
const stored = new Map();
let storageFails = false;
const sandbox = {
  console,
  Date,
  JSON,
  String,
  Number,
  Math,
  Array,
  Object,
  Set,
  Promise,
  URL,
  Blob,
  setTimeout: () => 0,
  clearTimeout() {},
  location: { hash: "" },
  window: { addEventListener() {} },
  localStorage: {
    getItem: (k) => stored.get(k) || null,
    setItem: (k, v) => {
      if (storageFails) throw Error("Quota exceeded");
      stored.set(k, v);
    },
  },
  document: {
    querySelector: (s) => {
      if (!nodes.has(s)) nodes.set(s, node());
      return nodes.get(s);
    },
    querySelectorAll: () => [],
    addEventListener() {},
    createElement: node,
  },
};
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(__dirname + "/../public/app.js", "utf8"), sandbox);
const run = (code) => vm.runInContext(code, sandbox);
assert.equal(run("triage('Obstruction','Blocked').priority"), "High");
assert.equal(run("triage('Obstruction','Passable').priority"), "Medium");
assert.equal(run("matches('Poor lighting','Lakeside Walk').length"), 1);
assert.equal(
  run(
    "overdue({status:'In progress',priority:'High',created:hoursAgo(30),lastManagementUpdate:hoursAgo(1)})",
  ),
  false,
  "A recent management update restarts follow-up timing",
);
assert.equal(
  run("overdue({status:'In progress',priority:'High',created:hoursAgo(30)})"),
  true,
);
assert.equal(
  run(
    "overdue({status:'Awaiting verification',priority:'High',created:hoursAgo(100)})",
  ),
  false,
  "Resident review is not in the management follow-up queue",
);
assert.equal(
  run(
    "overdue({status:'Reported',priority:'High',created:hoursAgo(100),cycleOpened:hoursAgo(1)})",
  ),
  false,
  "Reopening starts a new follow-up window without rewriting creation",
);
assert.equal(run("reports.filter(isSample).length"), 4);
const before = run("JSON.stringify(reports)");
storageFails = true;
assert.equal(run("commitChange(()=>{reports[0].votes+=1})"), false);
assert.equal(
  run("JSON.stringify(reports)"),
  before,
  "Failed storage must roll back in-memory state",
);
storageFails = false;
assert.equal(run("commitChange(()=>{reports[0].votes+=1})"), true);
assert.equal(JSON.parse(stored.get("safetown-portfolio-v1"))[0].votes, 8);
assert.equal(
  run("esc('<img onerror=alert(1)>')"),
  "&lt;img onerror=alert(1)&gt;",
);
for (const hash of ["", "#missing", "#__proto__", "#constructor", "#toString"]) {
  assert.equal(run(`pageName(${JSON.stringify(hash)})`), "overview");
  sandbox.location.hash = hash;
  assert.doesNotThrow(() => run("render()"));
}
assert.equal(run("pageName('#reports')"), "reports");
assert.equal(run("decodeReports(null).length"), 4);
assert.equal(run("decodeReports('[]').length"), 0);
assert.equal(run("decodeReports(JSON.stringify(seed())).length"), 4);
for (const raw of ['{', 'null', '{}', '[null]', '[{}]']) {
  assert.throws(() => run(`decodeReports(${JSON.stringify(raw)})`));
}
assert.throws(() => run("decodeReports(JSON.stringify([seed()[0], seed()[0]]))"));
assert.equal(run("validReport({...seed()[0], photo: 'bad-image'})"), false);
assert.equal(run("validReport({...seed()[0], events: null})"), false);
run("unreadableRecords = 'broken data'");
const savedBeforeRecovery = stored.get("safetown-portfolio-v1");
assert.equal(run("commitChange(()=>reports[0].votes++)"), false);
assert.equal(stored.get("safetown-portfolio-v1"), savedBeforeRecovery);
run("unreadableRecords = null");
console.log("PASS: reporting, persistence, invalid routes and saved-data recovery regression checks.");

// Backups accept legacy exports and version 1 without overwriting current records.
const backup = (reports, extra = {}) => JSON.stringify({ project: 'SafeTown', reports, ...extra });
const original = JSON.parse(run('JSON.stringify(seed())'));
const decoded = raw => run(`decodeBackup(${JSON.stringify(raw)})`);
assert.equal(decoded(backup(original)).length, 4);
assert.equal(decoded(backup(original, { schemaVersion: 1 })).length, 4);
assert.equal(decoded(backup([])).length, 0);
for (const raw of ['{', 'null', '{}', backup(original, {schemaVersion: 99}), backup([original[0], original[0]]), backup([{...original[0], priority:'Urgent'}]), backup([{...original[0], sample:'false'}]), backup([{...original[0], id:'ST-99999999999999999999'}]), backup([{...original[0], resolvedAt:'invalid'}]), backup([{...original[0], photo:'javascript:alert(1)'}]), backup(Array(1001).fill(original[0]))]) {
  assert.throws(() => decoded(raw));
}
assert.throws(() => decoded(' '.repeat(10 * 1024 * 1024 + 1)));
run('reports = decodeBackup(JSON.stringify({project:"SafeTown", reports:seed()}))');
assert.equal(run('planImport(reports, reports).duplicates'), 4);
assert.equal(run('planImport(reports, [{...reports[0], title:"Changed"}]).conflicts.length'), 1);
assert.equal(run('planImport(reports, [{...reports[0], id:"ST-2000"}]).additions.length'), 1);
assert.equal(run('planImport(reports, [Object.fromEntries(Object.entries(reports[0]).reverse())]).duplicates'), 1);
run('pendingImport = [{...reports[0], id:"ST-2000"}]');
const beforeImport = run('JSON.stringify(reports)');
storageFails = true;
run('applyImport()');
assert.equal(run('JSON.stringify(reports)'), beforeImport, 'Quota failure rolls back the whole import');
assert.equal(run('pendingImport.length'), 1, 'Failed import remains available for retry');
storageFails = false;
run('modal.close = () => {}; applyImport()');
assert.equal(run('reports.length'), 5);
assert.equal(JSON.parse(stored.get('safetown-portfolio-v1')).length, 5);
assert.equal(run('pendingImport'), null);
run('pendingImport = [{...reports[0], title:"Conflict"}]; applyImport()');
assert.equal(run('reports.length'), 5, 'Conflicts do not change stored reports');
console.log('PASS: backup compatibility, validation, conflict detection, idempotency and atomic import.');

// Two installations seed the same IDs but at different times.
run(`const fresh = seed().map(r => ({...r, sample:true}));
  const old = fresh.map(r => ({...r, created:'2020-01-01T00:00:00Z'}));
  const submitted = {...old[0], id:'ST-9191', sample:false, title:'Garden gate'};
  const prior = [...old, submitted];
  const transfer = decodeBackup(JSON.stringify({project:'SafeTown',schemaVersion:1,reports:backupRecords(prior,'created')}));`);
assert.equal(run("planImport(fresh, backupRecords(prior,'all')).conflicts.length"),4);
assert.equal(run("planImport(fresh, transfer).conflicts.length"),0);
assert.equal(run("planImport(fresh, transfer).additions[0].id"),'ST-9191');
assert.equal(run("JSON.stringify(transfer[0].events)"),run("JSON.stringify(submitted.events)"));
assert.equal(run("planImport([...fresh,submitted], transfer).duplicates"),1);
assert.equal(run("backupRecords(fresh,'created').length"),0);
console.log('PASS: portable backups restore non-sample reports across fresh installations.');

const garden = run("seed().find(r => r.id === 'ST-1044')");
const boundary = Date.parse(garden.accessPlan.until);
assert.equal(run(`planState(${JSON.stringify(garden)}, ${boundary - 1})`), 'current');
assert.equal(run(`planState(${JSON.stringify(garden)}, ${boundary})`), 'expired');
garden.accessPlan.flagged = true;
assert.equal(run(`accessPanel(${JSON.stringify(garden)}, false)`).includes(garden.accessPlan.note), false);
garden.accessPlan.until = 'invalid';
assert.equal(run(`validReport(${JSON.stringify(garden)})`), false);
console.log('PASS: temporary access expiry, disputed directions and backup validation.');

// An open report must stop displaying instructions when their review time passes.
let expiryCallback;
const originalTimeout = sandbox.setTimeout;
sandbox.setTimeout = callback => { expiryCallback = callback; return 1; };
run("const expiringReport = seed().find(r => r.id === 'ST-1044'); modal.open = true; refreshAccessAtExpiry(expiringReport);");
assert.equal(typeof expiryCallback, 'function');
run("expiringReport.accessPlan.until = '2020-01-01T00:00:00Z'");
expiryCallback();
const expiryReadout = nodes.get("[data-access-readout]").innerHTML;
assert.ok(expiryReadout.includes("Review overdue"));
assert.ok(!expiryReadout.includes("Use the garden entrance"));
sandbox.setTimeout = originalTimeout;
console.log('PASS: an open report withdraws access instructions at expiry.');

// Guided practice stays separate from saved reports and enforces every stage.
const practiceReportsBefore = run('JSON.stringify(reports)');
const practiceStorageBefore = JSON.stringify([...stored]);
assert.equal(run("pageName('#walkthrough')"), 'walkthrough');
assert.throws(() => run("advancePractice(newPracticeCase(),'verify',{checked:true})"));
assert.throws(() => run("advancePractice(newPracticeCase(),'report',{title:' '})"));
run("practiceCase = advancePractice(newPracticeCase(),'report',{title:'Branch blocks the garden entrance'})");
assert.equal(run('practiceCase.stage'), 1);
run("practiceCase = advancePractice(practiceCase,'assign',{assignee:'Grounds team'})");
run("practiceCase = advancePractice(practiceCase,'repair',{repair:'Removed the branch and cleared the entrance.'})");
assert.throws(() => run("advancePractice(practiceCase,'verify',{checked:false})"));
run("practiceCase = advancePractice(practiceCase,'reopen',{reason:'Smaller branches remain on the path.'})");
assert.equal(run('practiceCase.stage'), 2);
assert.equal(run('practiceCase.events.length'), 4);
run("practiceCase = advancePractice(practiceCase,'repair',{repair:'Cleared the remaining branches from the path.'})");
run("practiceCase = advancePractice(practiceCase,'verify',{checked:true})");
assert.equal(run('practiceCase.stage'), 4);
assert.equal(run('practiceCase.events.length'), 6);
assert.throws(() => run("advancePractice(practiceCase,'verify',{checked:true})"));
assert.equal(run('JSON.stringify(reports)'), practiceReportsBefore);
assert.equal(JSON.stringify([...stored]), practiceStorageBefore);
assert.ok(run('walkthrough()').includes('Practice complete'));
console.log('PASS: guided case sequencing, reopening, verification and isolation from saved reports.');
