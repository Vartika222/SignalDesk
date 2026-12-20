-- Phase 3: structured signals extracted from documents. One row per document, signal kind and
-- extractor version, so a new prompt or model sits next to the old one instead of overwriting it.
CREATE TABLE signals (
    id           BIGSERIAL PRIMARY KEY,
    document_id  BIGINT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    kind         TEXT NOT NULL,                 -- guidance_direction
    extractor    TEXT NOT NULL,                 -- prompt version + model, e.g. guidance-v1/qwen2.5:7b
    value        TEXT NOT NULL,                 -- the label actually kept (none if the quote failed)
    model_value  TEXT,                          -- what the model said, before the quote check
    quote        TEXT,
    quote_check  TEXT,                          -- verifier result, or no_passage when no model call
    published_at TIMESTAMPTZ NOT NULL,          -- copied from documents: the time the signal was public
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (document_id, kind, extractor)
);
CREATE INDEX signals_kind_value ON signals (kind, extractor, value);
