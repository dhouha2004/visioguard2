const zustandMiddleware = require('zustand/middleware') as typeof import('zustand/middleware');

export const createJSONStorage = zustandMiddleware.createJSONStorage;
export const persist = zustandMiddleware.persist;
