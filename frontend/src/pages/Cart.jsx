import React, { useState, useEffect } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import { useCart, getVariant, getVariantPrice, getVariantStock } from '../context/CartContext';
import { useAddress } from '../context/AddressContext';
import { useAuth } from '../context/AuthContext';
import { FaTrash, FaPlus, FaMinus, FaMapMarkerAlt, FaShoppingBag, FaTimes } from 'react-icons/fa';
import { toast } from 'react-hot-toast';
import { Loader } from '../components/Loader';
import { BACKEND_URL } from '../config';
import { calculateShippingFee, FREE_SHIPPING_THRESHOLD, SHIPPING_FEE_PER_KG, EXPECTED_DELIVERY_TEXT } from '../utils/shipping';

const getImageUrl = (img) => {
  if (!img) return '/placeholder.png';
  return img.startsWith('http') ? img : BACKEND_URL + img.replace(/^\/+/, '');
};

const Cart = () => {
  const navigate = useNavigate();
  const { cart, loading: cartLoading, error: cartError, initialized, updateQuantity, removeFromCart, clearCart } = useCart();
  const { addresses, selectedAddress, loading: addressLoading, selectAddress } = useAddress();
  const { isAuthenticated } = useAuth();
  const [showAddressForm, setShowAddressForm] = useState(false);
  // Contact + address details for customers ordering without an account.
  const [guestForm, setGuestForm] = useState({ name: '', phone: '', email: '', street: '', city: '', state: '', pincode: '' });
  const [isLoading, setIsLoading] = useState(false);

  // Reset loading state when cart changes
  useEffect(() => {
    if (!cartLoading) {
      setIsLoading(false);
    }
  }, [cartLoading]);

  // Calculate cart totals with null checks
  const subtotal = cart?.reduce((total, item) => {
    if (!item || !item.product || !item.quantity) return total;
    return total + (getVariantPrice(item.product, item.unit) * item.quantity);
  }, 0) || 0;

  const shippingFee = calculateShippingFee(subtotal, cart);
  const total = subtotal + shippingFee;

  const handleGuestChange = (e) => {
    const { name, value } = e.target;
    setGuestForm((prev) => ({ ...prev, [name]: value }));
  };

  const handleQuantityChange = async (itemId, newQuantity) => {
    try {
      setIsLoading(true);
      const item = cart?.find(item => item._id === itemId);
      if (!item) {
        toast.error('Item not found in cart');
        return;
      }

      // Validate quantity against available stock for the selected weight
      const availableStock = getVariantStock(item.product, item.unit);

      if (newQuantity < 1) {
        toast.error('Minimum order quantity is 1');
        return;
      }

      if (newQuantity > availableStock) {
        toast.error(`Only ${availableStock} ${item.unit} available`);
        return;
      }

      await updateQuantity(itemId, newQuantity);
    } catch (error) {
      console.error('Error updating quantity:', error);
      toast.error('Failed to update quantity');
    } finally {
      setIsLoading(false);
    }
  };

  const handleRemoveItem = async (itemId) => {
    try {
      setIsLoading(true);
      const item = cart.find(item => item._id === itemId);
      if (!item) {
        toast.error('Item not found in cart');
        return;
      }
      await removeFromCart(itemId);
    } catch (error) {
      console.error('Error removing item:', error);
      toast.error('Failed to remove item from cart');
    } finally {
      setIsLoading(false);
    }
  };

  const handleClearCart = async () => {
    if (window.confirm('Are you sure you want to clear your cart?')) {
      try {
        setIsLoading(true);
        await clearCart();
        toast.success('Cart cleared successfully');
      } catch (error) {
        console.error('Error clearing cart:', error);
        toast.error('Failed to clear cart');
      } finally {
        setIsLoading(false);
      }
    }
  };

  const handleCheckout = () => {
    const hasInvalidItem = (cart || []).some((item) => !getVariant(item.product, item.unit));
    if (hasInvalidItem) {
      toast.error('Please remove the unavailable item(s) from your cart before checking out');
      return;
    }

    // Guest checkout: validate the details they typed in, no login needed.
    if (!isAuthenticated) {
      const name = guestForm.name.trim();
      const email = guestForm.email.trim();
      const phone = guestForm.phone.replace(/[\s-]/g, '').replace(/^(\+91|91)(?=\d{10}$)/, '');
      const street = guestForm.street.trim();
      const city = guestForm.city.trim();
      const state = guestForm.state.trim();
      const pincode = guestForm.pincode.trim();

      if (name.length < 2) return toast.error('Please enter your name');
      if (!/^[6-9]\d{9}$/.test(phone)) return toast.error('Please enter a valid 10-digit mobile number');
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return toast.error('Please enter a valid email address');
      if (street.length < 3) return toast.error('Please enter your street address');
      if (city.length < 2) return toast.error('Please enter your city');
      if (state.length < 2) return toast.error('Please enter your state');
      if (!/^\d{6}$/.test(pincode)) return toast.error('Please enter a valid 6-digit pincode');

      navigate('/payment', {
        state: {
          orderData: {
            items: cart || [],
            subtotal,
            total,
            address: { street, city, state, pincode },
            guest: { name, email, phone }
          }
        }
      });
      return;
    }

    if (!selectedAddress) {
      toast.error('Please select a delivery address');
      return;
    }

    const orderData = {
      items: cart || [],
      subtotal,
      total,
      address: selectedAddress
    };

    navigate('/payment', { state: { orderData } });
  };

  if (!initialized || cartLoading || addressLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <Loader />
      </div>
    );
  }

  if (cartError) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="text-center">
          <p className="text-red-600 mb-4">{cartError}</p>
          <button
            onClick={() => window.location.reload()}
            className="bg-primary-600 text-white px-6 py-2 rounded-md hover:bg-primary-700 transition-colors duration-200"
          >
            Try Again
          </button>
        </div>
      </div>
    );
  }

  if (!cart || cart.length === 0) {
    return (
      <div className="min-h-screen bg-gradient-to-b from-gray-50 to-white py-12">
        <div className="container mx-auto px-4">
          <div className="max-w-4xl mx-auto">
            {/* Header Section */}
            <div className="text-center mb-12">
              <h1 className="text-4xl font-bold text-gray-900 mb-4">Shopping Cart</h1>
              <div className="w-20 h-1 bg-primary-600 mx-auto rounded-full mb-4"></div>
              <div className="text-sm text-gray-500 mb-2">
                {new Date().toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}
              </div>
              <div className="text-xs text-gray-400 mb-2">
                {(() => { const d = new Date(); return d.toLocaleDateString('en-GB'); })()}
              </div>
            </div>
            <div className="flex flex-col items-center justify-center">
              <FaShoppingBag className="h-24 w-24 text-gray-400 mb-4" />
              <h2 className="text-2xl font-semibold text-gray-900 mb-4">Your cart is empty</h2>
              <p className="text-gray-600 mb-8">Looks like you haven't added any items to your cart yet.</p>
              <button
                onClick={() => navigate('/products')}
                className="bg-primary-600 text-white px-6 py-3 rounded-md hover:bg-primary-700 transition-colors duration-200"
              >
                Continue Shopping
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gradient-to-b from-gray-50 to-white py-12">
      <div className="container mx-auto px-4">
        <div className="max-w-7xl mx-auto">
          {/* Header Section */}
          <div className="text-center mb-12">
            <h1 className="text-4xl font-bold text-gray-900 mb-4">Shopping Cart</h1>
            <div className="w-20 h-1 bg-primary-600 mx-auto rounded-full mb-4"></div>
            <div className="text-sm text-gray-500 mb-2">
              {new Date().toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}
            </div>
            <div className="text-xs text-gray-400 mb-2">
              {(() => { const d = new Date(); return d.toLocaleDateString('en-GB'); })()}
            </div>
          </div>
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
            {/* Cart Items */}
            <div className="lg:col-span-2">
              <div className="bg-white rounded-xl shadow-sm overflow-hidden">
                <div className="divide-y divide-gray-200">
                  {cart.map((item) => (
                    <div key={item._id} className="p-6 flex items-center gap-6">
                      <div className="flex-shrink-0 w-24 h-24 rounded-lg overflow-hidden bg-gray-100 border border-gray-200">
                        <img
                          src={getImageUrl(item?.product?.images?.[0])}
                          alt={item?.product?.name}
                          className="w-full h-full object-cover"
                        />
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center justify-between gap-4">
                          <h3 className="text-lg font-medium text-gray-900 truncate flex-1">{item?.product?.name}</h3>
                          <div className="flex items-center gap-2">
                            {getVariant(item.product, item.unit) && (
                              <p className="text-lg font-medium text-gray-900">₹{getVariantPrice(item.product, item.unit) * item.quantity}</p>
                            )}
                            <button
                              onClick={() => handleRemoveItem(item._id)}
                              disabled={isLoading}
                              className="w-8 h-8 flex items-center justify-center rounded-full border border-primary-200 text-primary-600 hover:bg-primary-50 hover:text-primary-700 transition-colors duration-200 focus:outline-none focus:ring-2 focus:ring-primary-300 disabled:opacity-50 disabled:cursor-not-allowed"
                              title="Remove item"
                            >
                              <FaTrash className="w-4 h-4" />
                            </button>
                          </div>
                        </div>
                        {getVariant(item.product, item.unit) ? (
                          <>
                            <p className="mt-1 text-sm text-gray-500">₹{getVariantPrice(item.product, item.unit)} per {item.unit}</p>
                            <div className="mt-4 flex items-center gap-2">
                              <button
                                onClick={() => handleQuantityChange(item._id, item.quantity - 1)}
                                disabled={isLoading || item.quantity <= 1}
                                className="text-primary-600 hover:text-primary-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors duration-200 border border-primary-200 rounded-full w-8 h-8 flex items-center justify-center"
                              >
                                <FaMinus />
                              </button>
                              <span className="mx-2 text-gray-900 font-semibold">{item.quantity}</span>
                              <button
                                onClick={() => handleQuantityChange(item._id, item.quantity + 1)}
                                disabled={isLoading || item.quantity >= getVariantStock(item.product, item.unit)}
                                className="text-primary-600 hover:text-primary-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors duration-200 border border-primary-200 rounded-full w-8 h-8 flex items-center justify-center"
                              >
                                <FaPlus />
                              </button>
                            </div>
                          </>
                        ) : (
                          <p className="mt-1 text-sm text-red-600">
                            This item's weight option is no longer available — please remove it and add it again.
                          </p>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
              <button
                onClick={handleClearCart}
                disabled={isLoading}
                className="mt-6 flex items-center px-4 py-2 text-red-600 hover:text-red-700 bg-red-50 hover:bg-red-100 rounded-md transition-colors duration-200"
              >
                <FaTrash className="mr-2" />
                Clear Cart
              </button>
            </div>
            {/* Order Summary */}
            <div className="lg:col-span-1">
              <div className="bg-white rounded-xl shadow-sm p-6">
                <h2 className="text-lg font-medium text-gray-900 mb-4">Order Summary</h2>
                {isAuthenticated ? (
                  <>
                    {/* Delivery Address */}
                    <div className="mb-6">
                      <h3 className="text-sm font-medium text-gray-900 mb-2">Delivery Address</h3>
                      {addresses && addresses.length > 0 ? (
                        <div className="space-y-2">
                          {addresses.map((address) => (
                            <div
                              key={address._id}
                              onClick={() => selectAddress(address)}
                              className={`p-3 border rounded-md cursor-pointer transition-colors duration-200 ${selectedAddress?._id === address._id ? 'border-primary-500 bg-primary-50' : 'border-gray-200 hover:border-primary-500'}`}
                            >
                              <div className="flex items-start">
                                <FaMapMarkerAlt className="text-primary-500 mt-1 mr-2" />
                                <div>
                                  <p className="text-sm text-gray-900">{address.street}</p>
                                  <p className="text-sm text-gray-500">{address.city}, {address.state} {address.pincode}</p>
                                </div>
                              </div>
                            </div>
                          ))}
                          <button
                            onClick={() => navigate('/address')}
                            className="w-full text-sm text-primary-600 hover:text-primary-700 transition-colors duration-200"
                          >
                            + Add New Address
                          </button>
                        </div>
                      ) : (
                        <div className="text-center py-4">
                          <p className="text-sm text-gray-500 mb-2">No addresses found</p>
                          <button
                            onClick={() => navigate('/address')}
                            className="text-sm text-primary-600 hover:text-primary-700 transition-colors duration-200"
                          >
                            Add Address
                          </button>
                        </div>
                      )}
                    </div>
                    <div className="mb-6 p-3 bg-green-50 border border-green-100 rounded-md text-sm text-green-800">
                      {EXPECTED_DELIVERY_TEXT}
                    </div>
                  </>
                ) : (
                  <div className="mb-6 space-y-3">
                    <div className="flex items-center justify-between">
                      <h3 className="text-sm font-medium text-gray-900">Your Details</h3>
                      <button
                        type="button"
                        onClick={() => navigate('/login', { state: { from: { pathname: '/cart' } } })}
                        className="text-xs text-primary-600 hover:text-primary-700"
                      >
                        Have an account? Log in
                      </button>
                    </div>
                    <input name="name" value={guestForm.name} onChange={handleGuestChange} placeholder="Full name" autoComplete="name" className="w-full border border-gray-300 rounded-md px-3 py-2 text-sm focus:ring-primary-500 focus:border-primary-500" />
                    <input name="phone" value={guestForm.phone} onChange={handleGuestChange} placeholder="Mobile number" inputMode="numeric" autoComplete="tel" className="w-full border border-gray-300 rounded-md px-3 py-2 text-sm focus:ring-primary-500 focus:border-primary-500" />
                    <input name="email" type="email" value={guestForm.email} onChange={handleGuestChange} placeholder="Email" autoComplete="email" className="w-full border border-gray-300 rounded-md px-3 py-2 text-sm focus:ring-primary-500 focus:border-primary-500" />
                    <h3 className="text-sm font-medium text-gray-900 pt-1">Delivery Address</h3>
                    <textarea name="street" value={guestForm.street} onChange={handleGuestChange} placeholder="Flat / house no, street, area" rows="2" autoComplete="street-address" className="w-full border border-gray-300 rounded-md px-3 py-2 text-sm focus:ring-primary-500 focus:border-primary-500" />
                    <div className="grid grid-cols-2 gap-3">
                      <input name="city" value={guestForm.city} onChange={handleGuestChange} placeholder="City" autoComplete="address-level2" className="w-full border border-gray-300 rounded-md px-3 py-2 text-sm focus:ring-primary-500 focus:border-primary-500" />
                      <input name="state" value={guestForm.state} onChange={handleGuestChange} placeholder="State" autoComplete="address-level1" className="w-full border border-gray-300 rounded-md px-3 py-2 text-sm focus:ring-primary-500 focus:border-primary-500" />
                    </div>
                    <input name="pincode" value={guestForm.pincode} onChange={handleGuestChange} placeholder="6-digit pincode" inputMode="numeric" maxLength={6} autoComplete="postal-code" className="w-full border border-gray-300 rounded-md px-3 py-2 text-sm focus:ring-primary-500 focus:border-primary-500" />
                    <div className="p-3 bg-green-50 border border-green-100 rounded-md text-sm text-green-800">
                      {EXPECTED_DELIVERY_TEXT}
                    </div>
                  </div>
                )}
                {/* Order Total */}
                <div className="border-t border-gray-200 pt-4">
                  <div className="flex justify-between mb-2">
                    <span className="text-gray-600">Subtotal</span>
                    <span className="font-medium">₹{subtotal}</span>
                  </div>
                  <div className="flex justify-between mb-2">
                    <span className="text-gray-600">Shipping</span>
                    {shippingFee === 0 ? (
                      <span className="font-medium text-green-600">FREE</span>
                    ) : (
                      <span className="font-medium">₹{shippingFee}</span>
                    )}
                  </div>
                  <p className="text-xs text-gray-500 mb-2">
                    {subtotal > FREE_SHIPPING_THRESHOLD
                      ? 'You get free shipping on this order.'
                      : `Courier charges ₹${SHIPPING_FEE_PER_KG} per kg. Free shipping on orders above ₹${FREE_SHIPPING_THRESHOLD} (add ₹${FREE_SHIPPING_THRESHOLD - subtotal + 1} more).`}
                  </p>
                  <div className="flex justify-between text-lg font-medium">
                    <span>Total</span>
                    <span className="text-primary-600">₹{total}</span>
                  </div>
                </div>
                <button
                  onClick={handleCheckout}
                  disabled={isLoading || (isAuthenticated && !selectedAddress)}
                  className="mt-6 w-full bg-primary-600 text-white py-3 px-4 rounded-md hover:bg-primary-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors duration-200"
                >
                  {isLoading ? 'Processing...' : 'Proceed to Payment'}
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default Cart; 