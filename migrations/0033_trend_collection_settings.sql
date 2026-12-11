CREATE TABLE trend_collection_settings (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    auto_probe_enabled boolean NOT NULL DEFAULT true
);
INSERT INTO trend_collection_settings DEFAULT VALUES;
