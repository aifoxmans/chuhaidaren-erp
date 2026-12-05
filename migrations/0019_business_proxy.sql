-- No row inherits the deployment route. An empty override selects a direct connection.
CREATE TABLE business_proxy (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    url_enc text NOT NULL
);
