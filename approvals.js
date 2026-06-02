import Redis from 'ioredis';

// Single shared Redis client with reconnect + error handling.
// Importing this everywhere avoids opening four separate connections
// and means a transient Redis blip won't crash the process.
const redis = new Redis(process.env.REDIS_URL, {
  maxRetriesPerRequest: 5,
  retryStrategy(times) {
    const delay = Math.min(times * 200, 5000);
    return delay;
  },
});

redis.on('error', (err) => {
  console.error('Redis error:', err.message);
});

redis.on('connect', () => {
  console.log('Redis connected.');
});

redis.on('reconnecting', () => {
  console.log('Redis reconnecting...');
});

export default redis;
