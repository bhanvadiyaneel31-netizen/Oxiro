# Oxiro Production Redis & Queue High Availability Configuration

This document outlines the architecture, connection policies, and failure modes for Redis and BullMQ queues in high-throughput production environments.

---

## 1. Architecture Topology

```
             +------------------------------+
             |   Oxiro Backend Instances    |
             | (Express HTTP / Queue Worker)|
             +--------------+---------------+
                            |
                 ioredis Sentinel Client
                            |
           +----------------+----------------+
           |                                 |
           v                                 v
+----------------------+          +----------------------+
|  Redis Sentinel 1-3  |          |  Redis Primary Node  |
|  (Quorum 2 of 3)     |          |  (Port 6379)         |
+----------------------+          +----------+-----------+
                                             |
                                    Asynchronous Sync
                                             |
                                             v
                                  +----------------------+
                                  | Redis Replica Node   |
                                  | (Read-only standby)  |
                                  +----------------------+
```

---

## 2. Configuration Parameters

### ioredis Sentinel Configuration
For production clusters running Redis Sentinel, configure environment variables:
```env
REDIS_SENTINELS=sentinel1:26379,sentinel2:26379,sentinel3:26379
REDIS_SENTINEL_NAME=mymaster
REDIS_PASSWORD=<strong_production_auth>
```

### BullMQ Queue Configuration
- `maxRetriesPerRequest: null`: Required by BullMQ so workers do not drop idle waiting connections.
- `commandTimeout`: Omitted on BullMQ connections to prevent spurious disconnections during blocking wait operations (`BRPOPLPUSH`/`BLMOVE`).
- Worker concurrency: Tuned to `10-25` workers per container depending on CPU allocation (`OUTBOUND_WORKER_CONCURRENCY=15`).

---

## 3. Failure Mode Behavior (Fail-Closed)

1. **Redis Network Outage**:
   - `outboundRateLimiterService` encounters connection timeout.
   - **Action**: Fails closed with `RATE_LIMIT_SERVICE_UNAVAILABLE`. Outbound messaging is temporarily paused to protect WhatsApp phone numbers from untracked spam flooding.
2. **Graceful Worker Teardown**:
   - On `SIGTERM` / `SIGINT`, backend traps signal and calls:
     ```typescript
     await closeOutboundWorker();
     await closeOutboundQueue();
     await closeRedis();
     ```
   - Running jobs complete before process exits; unstarted jobs remain durably stored in Redis for other replicas.
3. **Queue Persistence & Durability**:
   - Redis `appendonly yes` (AOF) with `appendfsync everysec` must be enabled on production instances to ensure no outbound jobs are lost during failover.
