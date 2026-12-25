'use strict';

// This approval applies only to the saved prefix of this existing migration.
// It is not a general permission to skip tables or rows after other failures.
const AUTHORISED_WAIVER = Object.freeze({
  ruleId: 'george-prod-grupo-remainder-2026-12-25',
  jobId: '9d6c6c74-0c58-4d28-a478-fb6bbea35575',
  contractHash: '7e46a653b91083e42d395b6c8f182f6ba402a598e0d14d3234798a821eae1571',
  schema: 'fbw_9d6c6c740c584d28',
  tableName: 'GEORGE_PROD_GRUPO',
  nextTableName: 'GEORGE_PROD_SERIE',
  tableIndex: 36,
  sourceTotal: 3270,
  retainedRows: 2100,
  skippedRows: 1170,
  errorCode: 'SOURCE_FLOAT_NONFINITE_UNSUPPORTED',
});
const AUDIT_KEYS = ['appliedAt', 'appliedBy', 'checkpointSha256', 'previousVersion', 'retainedRows',
  'ruleId', 'skippedRows', 'sourceError', 'sourceTotal'].sort();

function invalid() {
  const error = new Error('A dispensa registrada não corresponde à autorização desta execução.');
  error.code = 'DISPENSA_INVALIDA';
  throw error;
}
function sameJob(job) {
  return job?.id === AUTHORISED_WAIVER.jobId && job.contractHash === AUTHORISED_WAIVER.contractHash &&
    job.schema === AUTHORISED_WAIVER.schema;
}
function waiverFor(job, counter) {
  if (!counter || !Object.hasOwn(counter, 'waiver')) return null;
  const waiver = counter.waiver;
  const rule = AUTHORISED_WAIVER;
  if (!waiver || typeof waiver !== 'object' || Array.isArray(waiver) || !sameJob(job) ||
      counter.nome !== rule.tableName || counter.total !== rule.sourceTotal || counter.copied !== rule.retainedRows ||
      Object.keys(waiver).sort().join('|') !== AUDIT_KEYS.join('|') ||
      waiver.ruleId !== rule.ruleId || waiver.sourceTotal !== rule.sourceTotal ||
      waiver.retainedRows !== rule.retainedRows || waiver.skippedRows !== rule.skippedRows ||
      waiver.sourceError !== rule.errorCode ||
      typeof waiver.appliedBy !== 'string' || !waiver.appliedBy.trim() || waiver.appliedBy.length > 200 ||
      typeof waiver.appliedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(waiver.appliedAt) ||
      !Number.isFinite(Date.parse(waiver.appliedAt)) ||
      !Number.isSafeInteger(waiver.previousVersion) || waiver.previousVersion < 0 ||
      typeof waiver.checkpointSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(waiver.checkpointSha256)) invalid();
  return waiver;
}
function copyTarget(job, counter) {
  const waiver = waiverFor(job, counter);
  return waiver ? waiver.retainedRows : counter.total;
}
function pendingWaiver(job) {
  const rule = AUTHORISED_WAIVER;
  const counter = job?.tables?.[rule.tableIndex];
  return sameJob(job) && ['erro', 'pausado'].includes(job.status) &&
    (!job.leaseUntil || (Number.isFinite(new Date(job.leaseUntil).getTime()) && new Date(job.leaseUntil).getTime() <= Date.now())) &&
    job.error?.code === rule.errorCode && job.state?.phase === 'copy' && job.state.targetReady === true &&
    job.state.tableIndex === rule.tableIndex && job.state.offset === rule.retainedRows &&
    job.tables.length === 44 && counter?.nome === rule.tableName &&
    counter.total === rule.sourceTotal && counter.copied === rule.retainedRows && counter.verified === 0 &&
    !Object.hasOwn(counter, 'waiver') && job.tables[rule.tableIndex + 1]?.nome === rule.nextTableName;
}

module.exports = { AUTHORISED_WAIVER, waiverFor, copyTarget, pendingWaiver };
