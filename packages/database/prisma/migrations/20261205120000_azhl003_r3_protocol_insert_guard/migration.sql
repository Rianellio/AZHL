-- AZHL-003-R3 (finding F1): a protocol revision is born as a DRAFT with no lifecycle timestamps.
-- The operator holds INSERT on game_protocols; without this guard it could insert a revision
-- directly as PUBLISHED / SUPERSEDED / WITHDRAWN (fabricated history, or a SUPERSEDED row that
-- azhl_publish_protocol accepts). Lifecycle states and timestamps are reached only through the
-- publication functions (UPDATE, checked by game_protocols_guard). Additive: earlier migrations
-- and existing rows (published history included) are unchanged — the guard fires on INSERT only.

CREATE FUNCTION "game_protocols_insert_guard"() RETURNS trigger AS $$
BEGIN
  IF NEW."state" IS DISTINCT FROM 'DRAFT'
     OR NEW."publishedAt" IS NOT NULL
     OR NEW."supersededAt" IS NOT NULL
     OR NEW."withdrawnAt" IS NOT NULL THEN
    RAISE EXCEPTION 'a new protocol revision must be a DRAFT without lifecycle timestamps (protocol %)', NEW."id"
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "game_protocols_insert_guard_trg"
  BEFORE INSERT ON "game_protocols"
  FOR EACH ROW EXECUTE FUNCTION "game_protocols_insert_guard"();
