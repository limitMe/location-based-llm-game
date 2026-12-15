import { z } from 'zod';
import { extendZodWithOpenApi } from '@asteasolutions/zod-to-openapi';

// Must run before any schema calls `.openapi(...)`.
extendZodWithOpenApi(z);

export { z };
