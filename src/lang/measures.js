'use strict';

/**
 * The enforcement measures, mirrored from the plugin.
 *
 * The module does not depend on the editor API.
 */

/** Temporal class of each measure: an instantaneous measure takes no span, a temporal one requires a finite span, the permanent one fixes it. */
const TEMPORAL = Object.freeze({
    WARN: 'INSTANTANEOUS', CENSURE: 'INSTANTANEOUS', MUTE: 'TEMPORAL', KICK: 'INSTANTANEOUS', QUARANTINE: 'TEMPORAL',
    SUSPENSION: 'TEMPORAL', CUSTODY: 'PERMANENT',
});

/** Severity of each measure, ascending with harshness; it decides whether a change of measure is a mitigation or an aggravation. */
const SEVERITY = Object.freeze({ WARN: 0, CENSURE: 1, MUTE: 2, KICK: 3, QUARANTINE: 4, SUSPENSION: 5, CUSTODY: 6 });

module.exports = { TEMPORAL, SEVERITY };