'use strict';
// What each logic-check rule means, why it matters and how to fix it: used by the PDF report.
module.exports = {
  'publish-before-save': {
    name: 'Message sent before the data is saved', cwe: 'CWE-696: Incorrect Behavior Order',
    why: 'A message or e-mail leaves the service before the database write in the same method. If the write then fails, other services have already acted on data that does not exist, and there is no way to take the message back.',
    fix: 'Save first and publish afterwards, ideally after the transaction commits (an outbox table, @TransactionalEventListener(AFTER_COMMIT), transaction.on_commit).'
  },
  'publish-in-transaction': {
    name: 'Message sent before the transaction commits', cwe: 'CWE-696: Incorrect Behavior Order',
    why: 'The message is sent while the database transaction is still open. If the commit fails, consumers act on data that was never saved. Even when it succeeds, a fast consumer may look for the row before it is visible.',
    fix: 'Publish after commit: use the transactional outbox pattern, an after-commit hook or event listener, or move the publish out of the transactional method.'
  },
  'remote-call-in-transaction': {
    name: 'Remote call inside a database transaction', cwe: 'CWE-400: Uncontrolled Resource Consumption',
    why: 'The database connection and its row locks stay held for as long as the remote service takes to answer. Under load this exhausts the connection pool. If the transaction rolls back afterwards, the remote side effect (a payment, an e-mail) is not undone.',
    fix: 'Make the remote call before the transaction or after it commits, and use a saga or compensating action for steps that must be undone together.'
  },
  'write-in-loop': {
    name: 'Database write inside a loop', cwe: 'CWE-1050: Excessive Platform Resource Consumption within a Loop',
    why: 'Every item costs a round trip to the database, so long lists are slow. If one write fails halfway, part of the data is saved and part is not.',
    fix: 'Collect the items and save them in one batch (saveAll, executemany, bulk insert) inside one transaction.'
  },
  'query-in-loop': {
    name: 'Query inside a loop (N+1)', cwe: 'CWE-1050: Excessive Platform Resource Consumption within a Loop',
    why: 'One query per item: the classic N+1 problem. It is fast with test data and slow in production.',
    fix: 'Load the data for all items with one query (WHERE id IN (...), a join, or eager loading).'
  },
  'remote-call-in-loop': {
    name: 'Remote call inside a loop', cwe: 'CWE-1050: Excessive Platform Resource Consumption within a Loop',
    why: 'One network call per item. Slow for long lists, and one failing call can stop the whole loop.',
    fix: 'Use a batch endpoint, or call in parallel with a concurrency limit and handle failures per item.'
  },
  'publish-in-loop': {
    name: 'Message published inside a loop', cwe: null,
    why: 'One message per item. That is often intended, but a failure halfway leaves some items announced and others not.',
    fix: 'Publish a batch message, or make consumers idempotent and the loop restartable.'
  },
  'http-no-timeout': {
    name: 'HTTP call without a timeout', cwe: 'CWE-1088: Synchronous Access of Remote Resource without Timeout',
    why: 'Without a timeout, a slow or hanging server blocks the caller forever. Threads or workers pile up until the service stops answering.',
    fix: 'Set connect and read timeouts on the client, and add retries with back-off or a circuit breaker where the call matters.'
  },
  'swallowed-exception': {
    name: 'Exception swallowed or only logged', cwe: 'CWE-390: Detection of Error Condition Without Action',
    why: 'The error disappears and the code carries on as if the operation worked. The caller cannot react, and the data may be left half-done.',
    fix: 'Handle the error, rethrow it (wrapped if needed), or return a result that tells the caller it failed. Catch the narrowest exception type you can.'
  },
  'unreachable-code': {
    name: 'Unreachable code', cwe: 'CWE-561: Dead Code',
    why: 'These statements never run because every path before them ends in return or throw. Usually it is leftover code, or a sign that a return is in the wrong place.',
    fix: 'Delete the dead statements, or move the return/throw so the intended code runs.'
  },
  'duplicate-case': {
    name: 'Duplicate case', cwe: 'CWE-561: Dead Code',
    why: 'The same label is handled twice in one switch: the second branch can never run, so whatever it was meant to do never happens.',
    fix: 'Merge the two branches, or correct the label that was meant to be different.'
  },
  'dead-branch': {
    name: 'Condition can never be true', cwe: 'CWE-570: Expression is Always False',
    why: 'The condition solver proved that this condition contradicts the checks before it on the same path, so the branch never runs. Typical cause: overlapping if / else-if ranges in the wrong order.',
    fix: 'Reorder the checks (most specific first) or correct the bounds.'
  },
  'dead-else': {
    name: 'Else branch can never run', cwe: 'CWE-571: Expression is Always True',
    why: 'The condition is always true here given the checks before it, so the else part is dead.',
    fix: 'Remove the else part, or correct the condition if the else part should be reachable.'
  },
  'redundant-check': {
    name: 'Check is always true', cwe: 'CWE-571: Expression is Always True',
    why: 'The checks before this one already guarantee it. Harmless, but it can hide a mistake in the earlier checks.',
    fix: 'Remove the redundant check, or verify the earlier checks are what you meant.'
  },
  'can-go-negative': {
    name: 'Value can go negative', cwe: 'CWE-191: Integer Underflow / CWE-840: Business Logic Errors',
    why: 'A stock, balance, quantity or similar value is reduced with no check that it stays at or above zero. The solver found a path on which the result can be negative: overselling, negative balances.',
    fix: 'Check before reducing (if stock < qty: reject), or do it atomically in the database: UPDATE ... SET stock = stock - ? WHERE id = ? AND stock >= ?.'
  },
  'self-invocation': {
    name: 'Annotation ignored on self-call', cwe: null,
    why: 'Spring applies @Transactional, @Async, @Cacheable and @Retryable through a proxy. A call to this.method() inside the same class skips the proxy, so the annotation has no effect.',
    fix: 'Move the annotated method to another bean, inject the bean into itself, or put the annotation on the calling method.'
  },
  'money-truncation': {
    name: 'Money truncated instead of rounded', cwe: 'CWE-682: Incorrect Calculation',
    why: 'Converting a decimal amount to cents with int(x * 100), Math.floor or a cast cuts the fraction off. Binary floating point stores 19.99 as 19.98999..., so it becomes 1998 cents. Customers are charged or credited a cent less on many amounts, and totals drift.',
    fix: 'Round instead of truncating: round(x * 100) in Python, Math.round(x * 100) in JavaScript or Java, Math.Round in C#. Better: keep money in a decimal type (Decimal, BigDecimal, decimal) from the moment it is parsed.'
  },
  'day-off-by-one': {
    name: 'Day count leaves out the last day', cwe: 'CWE-193: Off-by-one Error',
    why: 'Subtracting two dates counts the days between them, not the days from the first to the last one. A same-day booking counts 0 days (free) and an N-day rental is billed N-1 days. This is right for hotel nights, which is why names with "night" are skipped.',
    fix: 'If both the first and the last day count, add 1: (end - start).days + 1. Add a test for a same-day range.'
  },
  'lost-update': {
    name: 'Check-then-write race (lost update)', cwe: 'CWE-362: Race Condition / CWE-367: TOCTOU',
    why: 'The code reads a value (e.g. a balance), checks it, and then writes back a value computed from what it read. Two requests running at the same time both read the same old value, both pass the check, and the second write overwrites the first. Money or stock is created out of nothing. A transaction around the write alone does not help when the read happened outside it or without a row lock.',
    fix: 'Do the check and the change in one atomic statement: UPDATE accounts SET balance = balance - ? WHERE id = ? AND balance >= ?, then check the affected row count. Or lock the row when reading (SELECT ... FOR UPDATE, select_for_update(), @Lock(PESSIMISTIC_WRITE)) inside the same transaction, or use optimistic locking with a version column.'
  },
  'missing-lower-bound': {
    name: 'Input has no lower bound', cwe: 'CWE-840: Business Logic Errors / CWE-20: Improper Input Validation',
    why: 'A quantity or amount comes from the request and is checked from above (quantity > stock) or used in a calculation, but nothing rejects zero or negative values. The condition solver found a path on which a negative value reaches the end of the checks. A negative quantity makes the total negative: the customer is paid instead of charged.',
    fix: 'Validate the full range where the input is read: reject quantity < 1 (or amount <= 0) before using it. Validation libraries (pydantic conint(ge=1), Bean Validation @Min(1), zod .positive()) make this hard to forget.'
  },
  'state-bypass': {
    name: 'State check lets a finished record through', cwe: 'CWE-841: Improper Enforcement of Behavioral Workflow',
    why: 'The code moves a record to a new state (for example a ticket to checked_in) after checks that only rule out some states, a deny-list. Records in other final states, such as refunded or cancelled, pass those checks too. A refunded ticket can then still be used at the door, a cancelled order can still be shipped. The solver found a state that reaches the update.',
    fix: 'Check for the states the transition is allowed from (an allow-list: status === "paid"), not for the ones it is not. Put the condition in the UPDATE itself (... WHERE id = ? AND status = \'paid\') and check the affected row count, so two requests cannot both pass.'
  },
  'int32-overflow': {
    name: 'Total wraps around above 2,147,483,647', cwe: 'CWE-190: Integer Overflow or Wraparound',
    why: 'In JavaScript, x | 0, x >> 0 and ~~x convert a number to a 32-bit integer. Any value above 2,147,483,647 wraps around to a small or negative number. Used on a price times a quantity, a large order gets a tiny or negative total, and the buyer can be credited instead of charged.',
    fix: 'Do not use bitwise operators to round. Use Math.round or Math.trunc (numbers are exact up to 2^53), reject totals that are not Number.isSafeInteger, cap the quantity, or use BigInt for money.'
  },
  'date-without-zone': {
    name: 'Date and time read without a time zone', cwe: 'CWE-682: Incorrect Calculation',
    why: 'A date-time string such as "2026-05-01T23:59:59" without Z or an offset is read in the time zone of the server, not in the time zone the date was meant in. When records carry their own time zone, deadlines such as the end of ticket sales open or close hours too early or too late, and the result changes when the server moves.',
    fix: 'Convert local times with the record\'s own time zone (a helper such as zonedLocalToUtc, Temporal, Luxon or date-fns-tz), or store deadlines as UTC instants and compare instants only.'
  },
  'discount-stacking': {
    name: 'Discount codes can be repeated and stacked', cwe: 'CWE-837: Improper Enforcement of a Single, Unique Action',
    why: 'A discount is applied once for every code in a list that comes from the request, and the list is not de-duplicated. The same code can be sent several times and is applied again each time; different codes compound. Per-code usage limits do not help when the limit is checked before the use is counted, or is higher than the number of copies.',
    fix: 'Remove duplicates before the loop (new Set), decide whether codes may stack at all (often one code per order), and cap the total discount. Count each use atomically (UPDATE ... SET uses = uses + 1 WHERE code = ? AND uses < max_uses).'
  },
  'boxed-equality': {
    name: 'Boxed values compared with ==', cwe: 'CWE-595: Comparison of Object References Instead of Object Contents',
    why: 'In Java, == on Long, Integer, String or BigDecimal objects compares references, not values. Java caches Long and Integer values from -128 to 127, so the comparison works in tests with small ids and silently fails in production with larger ones. A guard such as "you cannot approve your own order" then never fires.',
    fix: 'Use Objects.equals(a, b), or compare primitives (a.longValue() == b). Make id fields primitive where null is not a valid value.'
  },
  'self-transfer': {
    name: 'Source and target can be the same', cwe: 'CWE-840: Business Logic Errors',
    why: 'A method moves an amount from one record to another, but nothing rejects the case where both are the same. Both reads return the same row; the source is saved with the amount taken off, then the target, saved from its stale copy, gets the amount added on top. The amount is created out of nothing.',
    fix: 'Reject from == to at the start, or update both rows with relative SQL (SET qty = qty - ? / qty + ?) so the order of saves no longer matters.'
  },
  'wrong-quantity-guard': {
    name: 'Guard checks the raw quantity, not what is free', cwe: 'CWE-840: Business Logic Errors',
    why: 'The record has a derived quantity (for example available() = onHand - reserved), but the guard compares the raw field (onHand) with the request before reserving or taking more. Units already reserved are counted as free, so the same stock can be promised to several orders.',
    fix: 'Compare the derived quantity (available()) and, under concurrency, do the check and the change in one guarded UPDATE.'
  },
  'unit-mismatch': {
    name: 'Value used in the wrong unit', cwe: 'CWE-682: Incorrect Calculation',
    why: 'A value counted in one unit (cases, packs, boxes) is passed where another unit is counted (units), while the project defines a conversion (unitsPerCase) that is not applied. Stock, prices or totals are off by the conversion factor.',
    fix: 'Multiply by the conversion factor where the unit changes, and name variables and methods after their unit (casesReceived, unitsOnHand) so mismatches are visible.'
  },
  'invariant-gap': {
    name: 'Field written without the check used elsewhere', cwe: 'CWE-840: Business Logic Errors',
    why: 'One method refuses to set a field below another (for example onHand below reserved), but this method writes the same field without that check. The invariant the rest of the code relies on can be broken through this path, leaving reserved stock uncovered.',
    fix: 'Apply the same check here, or move it into one method (or a database CHECK constraint) that every write goes through.'
  }
};
