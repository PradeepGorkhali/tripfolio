import serverless from 'serverless-http';
import { createApiApp } from '../../app.js';

const app = createApiApp();

export const handler = serverless(app, {
  basePath: '/.netlify/functions/api',
});
