/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: 'G4-no-prisma-in-http',
      severity: 'error',
      comment: 'G4: Nada em api/src/http/ importa @prisma/client',
      from: { path: '^api/src/http/' },
      to: { path: '(^|/)@prisma/client(/|$)' },
    },
    {
      name: 'G4-no-repositories-in-http',
      severity: 'error',
      comment: 'G4: Nada em api/src/http/ importa api/src/repositories/',
      from: { path: '^api/src/http/' },
      to: { path: '^api/src/repositories/' },
    },
    {
      name: 'G6-no-express-multer-in-services',
      severity: 'error',
      comment: 'G6: Nada em api/src/services/ importa express ou multer (inclusive import type)',
      from: { path: '^api/src/services/' },
      to: { path: '(^|/)((@types/)?(express|multer))(/|$)' },
    },
    {
      name: 'G6-no-http-in-services',
      severity: 'error',
      comment: 'G6: Nada em api/src/services/ importa api/src/http/ (inclusive import type)',
      from: { path: '^api/src/services/' },
      to: { path: '^api/src/http/' },
    },
    {
      name: 'G7-openai-only-in-integrations',
      severity: 'error',
      comment: 'G7: O pacote openai so pode ser importado em api/src/integrations/',
      from: {
        path: '^(api/src|web/src)/',
        pathNot: '^api/src/integrations/',
      },
      to: { path: '(^|/)openai(/|$)' },
    },
    {
      name: 'G8-no-api-in-web',
      severity: 'error',
      comment: 'G8: Nada em web/ importa arquivos de api/ (inclusive import type)',
      from: { path: '^web/' },
      to: { path: '^api/' },
    },
    {
      name: 'G9-no-circular',
      severity: 'error',
      comment: 'G9: Nenhum import circular em api/src/ nem em web/src/',
      from: { path: '^(api/src|web/src)/' },
      to: { circular: true },
    },
    {
      name: 'G11-pure-domain',
      severity: 'error',
      comment: 'G11: api/src/domain/ e nucleo puro e nao importa outras camadas ou infraestrutura',
      from: { path: '^api/src/domain/' },
      to: {
        path: '^api/src/(http|services|repositories|integrations|jobs|config)/|(^|/)((@types/)?(express|multer)|@prisma/client|openai)(/|$)',
      },
    },
  ],
  options: {
    tsPreCompilationDeps: true,
    doNotFollow: {
      path: 'node_modules',
    },
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'require', 'node', 'default', 'types'],
      extensions: ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.json'],
    },
  },
}
