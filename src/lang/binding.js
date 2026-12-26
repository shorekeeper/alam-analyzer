'use strict';

/**
 * Checks of sanction descriptors against the layouts they are issued under.
 *
 * The layouts are assembled the way the plugin assembles them: from the layout file and from the definitions stamped by every unit of the definitions directory, in order of unit name, the first producer of a key prevailing. A unit contributes what its own expansions and those of its imported sources stamp. A contribution is certain when every expansion behind it evaluated; while any contribution is uncertain, or the other units are not known, a missing layout is not reported, since the layout may be stamped where this analysis cannot see.
 *
 * When at most one of the fields a check reads varies by branch, every invalid combination is an error. When several vary, a combination may be excluded by a shared condition, so it is an error only when every combination is invalid.
 *
 * Codes: R012 layout not defined or disabled; R009 permission the system actor lacks for an annotation of the layout or for a change of its measure; R011 trigger window beyond the limitation period of the rule of the layout; R013 fixed duration outside the guideline of the layout without a stated ground; R006 temporal measure under a layout that declares no duration; W007 a check that cannot be established statically.
 *
 * The module does not depend on the editor API.
 */

const { permission } = require('./annotations');
const { span } = require('./diagnostics');
const duration = require('./duration');
const { stamp, compile, departs } = require('./layouts');
const { TEMPORAL, SEVERITY } = require('./measures');
const { limitation } = require('./rulebook');

const MITIGATE = 'minutiae.commute.mitigate';
const AGGRAVATE = 'minutiae.commute.aggravate';

/**
 * Returns what a unit contributes to the layouts: the definitions it and its imported sources stamp, and whether they are all known.
 *
 * @param {object|null} evaluation the product of evaluation, or null when the unit was not evaluated
 * @param {Array<object>} imports the link records of the unit
 * @param {boolean} faulty whether the unit reports an error
 * @returns {{layouts: Array<object>, certain: boolean}} the contribution; empty and uncertain for a unit that was not evaluated or reports an error
 */
function contribution(evaluation, imports, faulty) {
    if (faulty || evaluation === null) {
        return { layouts: [], certain: false };
    }
    const layouts = [];
    let certain = evaluation.layoutsKnown;
    const seen = new Set();
    for (const link of imports) {
        certain &&= link.status === 'ok';
        for (const unit of link.units) {
            if (!seen.has(unit.path)) {
                seen.add(unit.path);
                layouts.push(...unit.layouts);
                certain &&= unit.certain;
            }
        }
    }
    layouts.push(...stamp(evaluation.layouts));
    return { layouts, certain };
}

/**
 * Assembles the layouts a unit is checked against.
 *
 * @param {object} context the analysis context: 'layouts' holds the definitions of the layout file, 'siblings' the contributions of the other units by name, or null while they are not known
 * @param {{name: string, layouts: Array<object>, certain: boolean}} own the contribution of the unit itself
 * @returns {{layouts: Map<string, (object|null)>, certain: boolean}|null} the invocable layouts and whether the set is complete; null when the layout file is not known
 */
function viewOf(context, own) {
    if (!(context.layouts instanceof Map)) {
        return null;
    }
    const units = [...(context.siblings ?? []), own].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    return {
        layouts: compile(context.layouts, units.flatMap((unit) => unit.layouts), context.rules ?? null),
        certain: context.siblings !== null && units.every((unit) => unit.certain),
    };
}

/** Returns the related position of a layout the layout file defines, when the context names the file and the line; undefined for a stamped layout. */
function definedAt(context, key) {
    const files = context.files;
    if (!files || typeof files.layouts !== 'string' || !(files.layoutLines instanceof Map) || !context.layouts.has(key)) {
        return undefined;
    }
    const line = files.layoutLines.get(key);
    return line === undefined ? undefined : [{ file: files.layouts, span: span(line, 1, line, 1), message: "layout '::" + key + "' is defined here" }];
}

/** Counts the fields that hold more than one alternative. */
function varying(...sizes) {
    return sizes.filter((size) => size > 1).length;
}

/**
 * Checks layout uses against the layouts.
 *
 * @param {import('./tokens').TokenBuffer} tokens the token buffer
 * @param {Array<object>} uses the layout uses verification recorded
 * @param {{layouts: Map<string, (object|null)>, certain: boolean}} view the layouts, as {@link viewOf} assembles them
 * @param {object} context the analysis context; its policy supplies the grants and its rule registry the limitation periods
 * @param {import('./diagnostics').Diagnostics} diagnostics the sink receiving the diagnostics
 * @returns {void}
 */
function bind(tokens, uses, view, context, diagnostics) {
    const policy = context.policy ?? null;
    const rules = context.rules ?? null;
    const reported = new Set();
    const report = (code, use, message, isError, related) => {
        // One literal reached through several instantiations yields several uses; an identical finding is reported once.
        const id = code + ':' + use.lit.at + ':' + use.rule + ':' + message;
        if (reported.has(id)) {
            return;
        }
        reported.add(id);
        const text = "rule '" + use.rule + "': " + message;
        if (isError) {
            diagnostics.error(code, tokens.span(use.lit.at), text, related);
        } else {
            diagnostics.warning(code, tokens.span(use.lit.at), text);
        }
    };
    const error = (code, use, message, related) => report(code, use, message, true, related);
    const warn = (use, message) => report('W007', use, message, false);
    /** Reports the invalid combinations of one check: as errors when each is reachable or all are invalid, as one warning otherwise. */
    const settle = (code, use, problems, invalid, total, varied, doubt) => {
        if (invalid === 0) {
            return;
        }
        if (varied <= 1 || invalid === total) {
            // The problems are held by message, each with the key of the layout it concerns.
            problems.forEach((key, problem) => error(code, use, problem, definedAt(context, key)));
        } else {
            warn(use, doubt);
        }
    };

    for (const use of uses) {
        const bound = [];
        for (const key of use.keys) {
            const layout = view.layouts.get(key);
            if (layout === undefined) {
                if (view.certain) {
                    error('R012', use, "layout '::" + key + "' is not defined or is disabled");
                }
                continue;
            }
            if (layout === null) {
                continue;
            }
            bound.push(layout);
            // The resolver demands the permission of every effective annotation, and the annotations of the layout are among them.
            if (policy !== null) {
                for (const name of layout.annotations) {
                    if (!policy.grants(permission(name))) {
                        error('R009', use, "the system actor lacks '" + permission(name) + "', required by @" + name + " of layout '::" + key + "'", definedAt(context, key));
                    }
                }
            }
            const limit = limitation(rules, layout.rule);
            if (use.spanMs > 0n && limit > 0n && use.spanMs > limit) {
                error('R011', use, 'the trigger window of ' + duration.format(use.spanMs) + ' exceeds the limitation period of '
                    + duration.format(limit) + ' of rule ' + layout.rule + ", the primary rule of layout '::" + key + "'", definedAt(context, key));
            }
        }
        // The remaining checks compare the layout with the measure; a measure that depends on the event was reported by verification.
        if (bound.length === 0 || use.measures.length === 0) {
            continue;
        }

        // Beside a layout the measure travels as a commutation, free toward the measure of the layout and gated by direction otherwise.
        if (policy !== null) {
            const problems = new Map();
            let invalid = 0;
            for (const layout of bound) {
                for (const measure of use.measures) {
                    const order = SEVERITY[measure] - SEVERITY[layout.measure];
                    const node = order < 0 ? MITIGATE : order > 0 ? AGGRAVATE : null;
                    if (node !== null && !policy.grants(node)) {
                        invalid++;
                        problems.set("the system actor lacks '" + node + "', required to commute layout '::" + layout.key + "' from "
                            + layout.measure + ' to ' + measure, layout.key);
                    }
                }
            }
            settle('R009', use, problems, invalid, bound.length * use.measures.length, varying(bound.length, use.measures.length),
                'the layout and the measure both vary by branch; the commutation grants are not verified statically');
        }

        if (use.terms.length === 0) {
            continue;
        }
        // Without a statically known annotation list nothing proves the ground absent, so it is taken as stated.
        const grounds = use.grounds.length === 0 ? [true] : use.grounds;
        const spanless = new Map();
        const departures = new Map();
        let spanlessCount = 0;
        let departureCount = 0;
        let opaque = false;
        for (const layout of bound) {
            for (const measure of use.measures) {
                // A measure that is not temporal was judged against its term by verification; the layout adds nothing to it.
                if (TEMPORAL[measure] !== 'TEMPORAL') {
                    continue;
                }
                for (const term of use.terms) {
                    if (!term.fixed) {
                        if (layout.duration === null) {
                            spanlessCount++;
                            spanless.set('temporal measure ' + measure + " under layout '::" + layout.key
                                + "' requires Duration::Fixed: the layout declares no duration", layout.key);
                        }
                    } else if (term.span === null) {
                        opaque ||= (layout.duration !== null || layout.escalation.length > 0) && grounds.includes(false);
                    } else if (departs(layout, term.span)) {
                        for (const ground of grounds) {
                            if (!ground) {
                                departureCount++;
                                departures.set('fixed duration ' + duration.format(term.span) + " lies outside the guideline of layout '::"
                                    + layout.key + "'; state the ground with Annotation::Depart", layout.key);
                            }
                        }
                    }
                }
            }
        }
        const cells = bound.length * use.measures.length * use.terms.length;
        settle('R006', use, spanless, spanlessCount, cells, varying(bound.length, use.measures.length, use.terms.length),
            'the layout, the measure, and the duration vary by branch; their combinations are not verified statically');
        settle('R013', use, departures, departureCount, cells * grounds.length,
            varying(bound.length, use.measures.length, use.terms.length, grounds.length),
            'the fields deciding a departure from the layout guideline vary by branch; their combinations are not verified statically');
        if (opaque) {
            warn(use, 'a fixed duration under a layout depends on the event; the layout guideline is not verified statically');
        }
    }
}

module.exports = { contribution, viewOf, bind };