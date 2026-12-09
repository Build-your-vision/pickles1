// Two app processes behind nginx (hash by client IP), both running as the unprivileged "amanspices" user.
const common = {
  script: 'server.js',
  cwd: __dirname,
  uid: 'amanspices',
  gid: 'amanspices',
  max_memory_restart: '400M',
  kill_timeout: 10000,
  env: { NODE_ENV: 'production' },
};
module.exports = {
  apps: [
    { ...common, name: 'amanspices-backend', env: { ...common.env, PORT: '5012' } },
    { ...common, name: 'amanspices-backend-2', env: { ...common.env, PORT: '5014' } },
  ],
};
