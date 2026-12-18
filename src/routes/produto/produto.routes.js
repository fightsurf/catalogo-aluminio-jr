const express = require('express');
const multer = require('multer');
const router = express.Router();
const controller = require('../../controllers/produto/produto.controller');
const { requireAuth } = require('../../middlewares/adminAuth.middleware');

// O cadastro fiscal exige sessão administrativa e envio JSON da própria tela.
function protegerNcm(req,res,next) {
  if (!Object.prototype.hasOwnProperty.call(req.body || {},'ncm')) return next();
  return requireAuth(req,res,()=>{
    const origin=req.get('Origin');
    if (!req.is('application/json') || req.get('X-Fiscal-Request')!=='1' || req.get('Sec-Fetch-Site')==='cross-site' ||
        (origin && origin!==req.protocol+'://'+req.get('host'))) {
      return res.status(403).json({success:false,message:'Origem da alteração fiscal não permitida.'});
    }
    next();
  });
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 10 * 1024 * 1024,
    files: 1,
  },
  fileFilter: (req, file, cb) => {
    const tiposPermitidos = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];

    if (!tiposPermitidos.includes(file.mimetype)) {
      return cb(new Error('Formato invalido. Use JPG, PNG, WEBP ou GIF.'));
    }

    cb(null, true);
  },
});

function tratarErroUpload(err, req, res, next) {
  if (!err) return next();

  if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
    return res.status(400).json({ success: false, message: 'Imagem muito grande. Limite: 10 MB.' });
  }

  return res.status(400).json({ success: false, message: err.message || 'Erro no upload da imagem.' });
}

const uploadVideo = multer({
  storage: multer.memoryStorage(), limits: { fileSize: 50 * 1024 * 1024, files: 1 },
  fileFilter(req, file, cb) {
    cb(['video/mp4', 'video/webm', 'video/quicktime'].includes(file.mimetype) ? null : new Error('Use vídeo MP4, WEBM ou MOV.'), true);
  }
});
function tratarErroUploadVideo(err, req, res, next) {
  if (!err) return next();
  res.status(400).json({ success: false, message: err.code === 'LIMIT_FILE_SIZE' ? 'Vídeo muito grande. Limite: 50 MB.' : err.message });
}
// Compatibilidade com o upload existente do vídeo 1.
router.post('/:id/video', uploadVideo.single('video'), tratarErroUploadVideo, controller.uploadVideo);
router.post('/:id/videos/:posicao', uploadVideo.single('video'), tratarErroUploadVideo, controller.uploadVideo);
router.get('/', controller.listar);
router.get('/:id', controller.buscar);
router.post('/', protegerNcm, controller.criar);
router.put('/:id', protegerNcm, controller.atualizar);
router.patch('/:id/perfis-comerciais', controller.atualizarPerfisComerciais);
router.post('/:id/fotos/:posicao', upload.single('foto'), tratarErroUpload, controller.uploadFoto);
router.delete('/:id', controller.excluir);

module.exports = router;

