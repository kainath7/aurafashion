import mongoose from 'mongoose';

const productImageSchema = new mongoose.Schema(
  {
    url: { type: String, required: true },
    public_id: { type: String, default: '' },
    isPrimary: { type: Boolean, default: false },
    altText: { type: String, default: '' }
  },
  { _id: true }
);

const specificationSchema = new mongoose.Schema(
  {
    key: { type: String, required: true },
    value: { type: String, required: true }
  },
  { _id: false }
);

const externalShoppingLinkSchema = new mongoose.Schema(
  {
    marketplace: {
      type: String,
      required: [true, 'Marketplace is required'],
      enum: ['Amazon', 'Meesho', 'Flipkart', 'Myntra', 'Custom Store'],
      trim: true
    },
    productUrl: {
      type: String,
      required: [true, 'External product URL is required'],
      trim: true,
      validate: {
        validator: function (v) {
          try {
            const parsed = new URL(v);
            return parsed.protocol === 'http:' || parsed.protocol === 'https:';
          } catch {
            return false;
          }
        },
        message: 'External product URL must be a valid http or https URL'
      }
    },
    productTitle: {
      type: String,
      default: '',
      trim: true,
      maxlength: [200, 'External product title cannot exceed 200 characters']
    },
    productImage: {
      type: String,
      default: '',
      trim: true
    },
    productImagePublicId: {
      type: String,
      default: '',
      trim: true
    },
    customLabel: {
      type: String,
      default: '',
      trim: true,
      maxlength: [60, 'Custom button label cannot exceed 60 characters']
    },
    enabled: {
      type: Boolean,
      default: true
    }
  },
  { _id: true }
);

const productSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, 'Product name is required'],
      trim: true
    },
    slug: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true
    },
    description: {
      type: String,
      required: [true, 'Product description is required']
    },
    shortDescription: {
      type: String,
      trim: true
    },
    category: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Category',
      required: [true, 'Main category is required']
    },
    subcategory: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Category',
      default: null
    },
    brand: {
      type: String,
      default: 'Aura Fashion',
      trim: true
    },
    fabric: {
      type: String,
      trim: true
    },
    specifications: [specificationSchema],
    images: {
      type: [productImageSchema],
      validate: {
        validator: function (v) {
          return Array.isArray(v) && v.length > 0;
        },
        message: 'Product must have at least one image'
      }
    },
    basePrice: {
      type: Number,
      required: [true, 'Base price is required'],
      min: [0, 'Price must be positive']
    },
    discountPrice: {
      type: Number,
      default: null,
      validate: {
        validator: function (v) {
          return v === null || v < this.basePrice;
        },
        message: 'Discount price must be lower than base price'
      }
    },
    tags: [{ type: String, trim: true }],
    isFeatured: {
      type: Boolean,
      default: false
    },
    isNewArrival: {
      type: Boolean,
      default: false
    },
    isTrending: {
      type: Boolean,
      default: false
    },
    isBestSeller: {
      type: Boolean,
      default: false
    },
    isActive: {
      type: Boolean,
      default: true
    },
    relatedProducts: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Product'
      }
    ],
    ratingsAverage: {
      type: Number,
      default: 4.8,
      min: 1,
      max: 5
    },
    ratingsQuantity: {
      type: Number,
      default: 0
    },
    externalShoppingLinks: {
      type: [externalShoppingLinkSchema],
      default: []
    }
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true }
  }
);

// Virtual populate variants
productSchema.virtual('variants', {
  ref: 'ProductVariant',
  localField: '_id',
  foreignField: 'product'
});

export default mongoose.model('Product', productSchema);
