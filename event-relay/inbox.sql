CREATE TABLE IF NOT EXISTS commerce_inbox(event_id uuid PRIMARY KEY, body jsonb NOT NULL,
 received_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS commerce_event_conflicts(event_id uuid NOT NULL, topic text NOT NULL,
 partition_id integer NOT NULL, kafka_offset bigint NOT NULL, reason text NOT NULL,
 PRIMARY KEY(topic,partition_id,kafka_offset));
