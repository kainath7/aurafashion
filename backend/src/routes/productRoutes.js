import express from 'express';
import {
  getProducts,
  getProductByIdOrSlug,
  getProductRecommendations,
  getFilterMetadata,
  getProductsBatch,
  createProduct,
  updateProduct,
  deleteProduct,
  fetchExternalMetadataController
} from '../controllers/productController.js';
import { protectAdmin } from '../middleware/auth.js';
import { upload } from '../middleware/upload.js';

const router = express.Router();

const productUpload = upload.fields([
  { name: 'images', maxCount: 8 },
  { name: 'externalImages', maxCount: 20 }
]);

router.get('/', getProducts);
router.get('/filters', getFilterMetadata);
router.get('/batch', getProductsBatch);
router.post('/batch', getProductsBatch);
router.get('/:idOrSlug/recommendations', getProductRecommendations);
router.get('/:idOrSlug', getProductByIdOrSlug);

// Admin external marketplace metadata lookup & product management
router.post('/external-metadata', protectAdmin, fetchExternalMetadataController);
router.post('/', protectAdmin, productUpload, createProduct);
router.put('/:id', protectAdmin, productUpload, updateProduct);
router.delete('/:id', protectAdmin, deleteProduct);

export default router;
