import { INHERITED_PAYLOAD } from "./compress"

/** The predicate of the partial index `events_message_item` (message-revisions.ts); SQLite uses the index only when it is spelled out. */
const ITEM_TYPES = "('item.started', 'item.delta', 'item.completed')"
const ofItem = (table: string) => `${table}.type IN ${ITEM_TYPES} AND json_extract(${table}.payload, '$.itemId') = ?2`

/**
 * One item's rows (?1 session, ?2 item) from its own events and the forked prefix: the rows `events_read` has for it. Asked
 * through the view, SQLite builds the whole session before it looks at the item (about 60 ms for each item of a session of
 * 130,000 rows, with the daemon stopped meanwhile), so each branch seeks the item on its index instead.
 */
export const ITEM_ROWS = `SELECT o.seq, o.type, o.at, o.payload FROM events o INDEXED BY events_message_item WHERE o.session_id = ?1 AND ${ofItem("o")}
  UNION ALL
  SELECT p.seq, e.type, e.at, ${INHERITED_PAYLOAD} AS payload FROM (SELECT DISTINCT parent_id FROM transcript_prefix WHERE session_id = ?1) source
    CROSS JOIN events e INDEXED BY events_message_item ON e.session_id = source.parent_id AND ${ofItem("e")}
    CROSS JOIN transcript_prefix p INDEXED BY transcript_prefix_parent ON p.parent_id = e.session_id AND p.parent_seq = e.seq AND p.session_id = ?1`

/** `ITEM_ROWS` plus the sealed rows a thaw made visible: the rows `events_all` (sealed-turns.ts) has for the item. */
export const ITEM_ROWS_ALL = `${ITEM_ROWS}
  UNION ALL
  SELECT s.seq, s.type, s.at, s.payload FROM temp.sealed_rows s INDEXED BY sealed_rows_item WHERE s.session_id = ?1 AND ${ofItem("s")}`

/** The newest ?3 `item.started` rows before ?2 of `events_all`: each branch stops at the page on its key, then the pages merge. */
export const STARTS_BEFORE = `SELECT seq, type, at, payload FROM (
  SELECT * FROM (SELECT seq, type, at, payload FROM events WHERE session_id = ?1 AND type = 'item.started' AND seq < ?2 ORDER BY seq DESC LIMIT ?3)
  UNION ALL
  SELECT * FROM (SELECT p.seq, e.type, e.at, ${INHERITED_PAYLOAD} AS payload FROM transcript_prefix p CROSS JOIN events e ON e.session_id = p.parent_id AND e.seq = p.parent_seq
    WHERE p.session_id = ?1 AND e.type = 'item.started' AND p.seq < ?2 ORDER BY p.seq DESC LIMIT ?3)
  UNION ALL
  SELECT * FROM (SELECT seq, type, at, payload FROM temp.sealed_rows WHERE session_id = ?1 AND type = 'item.started' AND seq < ?2 ORDER BY seq DESC LIMIT ?3)
) ORDER BY seq DESC LIMIT ?3`
