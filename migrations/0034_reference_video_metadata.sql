CREATE TABLE studio_reference_videos (
    object_id uuid PRIMARY KEY REFERENCES media_objects(id) ON DELETE CASCADE,
    duration_seconds double precision NOT NULL CHECK (duration_seconds > 0),
    width integer NOT NULL CHECK (width > 0),
    height integer NOT NULL CHECK (height > 0),
    has_audio boolean NOT NULL
);
ALTER TABLE trend_works ADD COLUMN sound text;
