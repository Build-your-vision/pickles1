import React, { useState, useEffect } from 'react';
import { useNavigate, useLocation, Link } from 'react-router-dom';
import { useCart, getVariantPrice } from '../context/CartContext';
import { useAuth } from '../context/AuthContext';
import apiService from '../api/apiService';
import { toast } from 'react-hot-toast';
import { calculateShippingFee, EXPECTED_DELIVERY_TEXT } from '../utils/shipping';

const Payment = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const { cart, clearCart } = useCart();
  const { user } = useAuth();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [orderDetails, setOrderDetails] = useState(null);
  const [placedOrder, setPlacedOrder] = useState(null); // set after a successful guest order

  const orderData = location.state?.orderData;
  const guest = orderData?.guest; // present only when checking out without an account
  const isGuest = !user;

  // Nothing to pay for (e.g. page opened directly): send them back to the cart.
  // A guest also needs the contact details they typed in the cart.
  useEffect(() => {
    if (placedOrder) return;
    if (!orderData || (isGuest && !guest)) {
      navigate('/cart', { replace: true });
    }
  }, [orderData, guest, isGuest, placedOrder, navigate]);

  useEffect(() => {
    if (placedOrder) return;
    const subtotal = cart.reduce((sum, item) => sum + (getVariantPrice(item.product, item.unit) * item.quantity), 0);
    const shippingFee = cart.length === 0 ? 0 : calculateShippingFee(subtotal, cart);
    setOrderDetails({
      subtotal,
      shippingFee,
      total: subtotal + shippingFee,
      items: cart.map(item => ({
        name: item.product.name,
        product: item.product._id,
        unit: item.unit,
        quantity: item.quantity,
        price: getVariantPrice(item.product, item.unit)
      }))
    });
  }, [cart, placedOrder]);

  const loadRazorpayScript = () => {
    return new Promise((resolve) => {
      const script = document.createElement('script');
      script.src = 'https://checkout.razorpay.com/v1/checkout.js';
      script.onload = () => resolve(true);
      script.onerror = () => resolve(false);
      document.body.appendChild(script);
    });
  };

  const handlePayment = async () => {
    try {
      if (!orderDetails || !orderDetails.items?.length) {
        toast.error('No items in cart');
        return;
      }

      setLoading(true);
      setError(null);

      const orderPayload = {
        items: orderDetails.items,
        address: orderData?.address,
        totalAmount: orderDetails.total,
        user: {
          name: user?.name,
          email: user?.email,
          phone: user?.phone,
        },
      };

      // Step 1: Create Razorpay order (not DB order). Guests use their own
      // endpoint, which recomputes prices on the server.
      const razorpayOrder = isGuest
        ? await apiService.post('/guest/create-order', {
            items: orderDetails.items,
            customer: guest,
            address: orderData?.address
          })
        : await apiService.post('/payment/create-order', {
            amount: orderDetails.total,
            currency: 'INR',
            receipt: `order_${Date.now()}`
          });

      if (!razorpayOrder.data || !razorpayOrder.data.orderId) {
        throw new Error('Failed to create Razorpay order');
      }

      // If the server's total differs from what we showed, don't charge a surprise amount.
      if (isGuest && Number(razorpayOrder.data.total) !== Number(orderDetails.total)) {
        throw new Error('Prices have changed since you added these items. Please review your cart and try again.');
      }

      // Step 2: Load Razorpay script
      const scriptLoaded = await loadRazorpayScript();
      if (!scriptLoaded) {
        throw new Error('Failed to load Razorpay script');
      }

      // Step 3: Open Razorpay payment modal
      const options = {
        key: import.meta.env.VITE_RAZORPAY_KEY_ID || 'rzp_test_rtsWNkrDp1dlT7',
        amount: razorpayOrder.data.amount,
        currency: razorpayOrder.data.currency,
        name: 'Amanspices',
        description: 'Payment for your order',
        order_id: razorpayOrder.data.orderId,
        handler: async function (response) {
          try {
            if (isGuest) {
              const verifyResponse = await apiService.post('/guest/verify-payment', {
                razorpay_order_id: response.razorpay_order_id,
                razorpay_payment_id: response.razorpay_payment_id,
                razorpay_signature: response.razorpay_signature,
                items: orderDetails.items,
                customer: guest,
                address: orderData?.address
              });

              if (!verifyResponse.data.success) {
                throw new Error(verifyResponse.data.error || 'Payment verification failed');
              }

              toast.success('Payment successful! Your order is placed.');
              setPlacedOrder({
                id: verifyResponse.data.order._id,
                total: verifyResponse.data.order.totalAmount
              });
              await clearCart();
              return;
            }

            const verifyResponse = await apiService.post('/payment/verify-payment', {
              razorpay_order_id: response.razorpay_order_id,
              razorpay_payment_id: response.razorpay_payment_id,
              razorpay_signature: response.razorpay_signature,
              orderData: {
                ...orderPayload,
                paymentMethod: 'Online',
                paymentStatus: 'Paid',
                razorpayPaymentId: response.razorpay_payment_id
              }
            });

            if (verifyResponse.data.success) {
              toast.success('Payment successful!');
              const response = await apiService.post('/orders', orderPayload);

              if (!response.data.success && !response.data.orderId) {
                throw new Error(response.data.message || 'Error creating order');
              }

              await clearCart();
              navigate('/orders', {
                state: {
                  orderId: verifyResponse.data.order._id,
                  otp: verifyResponse.data.order.otp,
                  userDetails: user,
                  orderSummary: orderDetails
                }
              });
            } else {
              throw new Error(verifyResponse.data.error || 'Payment verification failed');
            }
          } catch (error) {
            console.error('Payment verification error:', error);
            const errorMessage = error.response?.data?.error || error.message || 'Payment verification failed';
            toast.error(errorMessage);
            setError({
              message: errorMessage,
              details: error.response?.data?.details
            });
          }
        },
        prefill: {
          name: user?.name || guest?.name,
          email: user?.email || guest?.email,
          contact: user?.phone || guest?.phone
        },
        theme: {
          color: '#FFB800'
        },
        modal: {
          ondismiss: function () {
            setLoading(false);
          }
        }
      };

      const razorpay = new window.Razorpay(options);
      razorpay.open();
    } catch (error) {
      console.error('Payment error:', error);
      const message = error.response?.data?.error || error.message || 'Payment failed';
      setError({ message });
      toast.error(message);
    } finally {
      setLoading(false);
    }
  };

  // Guest order confirmation (logged-in users are taken to their Orders page instead).
  if (placedOrder) {
    return (
      <div className="min-h-screen py-12 px-4 sm:px-6 lg:px-8 bg-white">
        <div className="max-w-md mx-auto bg-white rounded-lg shadow-md p-6 text-center">
          <h2 className="text-2xl font-bold text-green-700 mb-2">Order placed!</h2>
          <p className="text-gray-700 mb-4">Thank you for shopping with Aman Spices and Pickles.</p>
          <div className="bg-green-50 border border-green-100 rounded-md p-4 text-left text-sm text-green-900 space-y-1 mb-4">
            <p><span className="font-semibold">Order ID:</span> {placedOrder.id}</p>
            <p><span className="font-semibold">Amount paid:</span> ₹{placedOrder.total}</p>
            <p>{EXPECTED_DELIVERY_TEXT}</p>
            <p>A confirmation has been sent to {guest?.email}.</p>
          </div>
          <Link
            to="/products"
            className="inline-block px-6 py-2 rounded-md text-white"
            style={{ backgroundColor: '#98A869' }}
          >
            Continue Shopping
          </Link>
        </div>
      </div>
    );
  }

  if (!orderDetails) {
    return (
      <div className="min-h-screen py-12 px-4 sm:px-6 lg:px-8 bg-white">
        <div className="max-w-md mx-auto bg-white rounded-lg shadow-md p-6">
          <div className="text-center">
            <p className="text-gray-500">Loading order details...</p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen py-12 px-4 sm:px-6 lg:px-8 bg-white">
      <div className="max-w-md mx-auto bg-white rounded-lg shadow-md p-6">
        <h2 className="text-2xl font-bold text-gray-900 mb-6">Payment Details</h2>

        {error && (
          <div className="bg-red-50 text-red-500 p-4 rounded-md mb-4">
            {error.message}
            {error.details && (
              <div className="text-sm mt-2">{error.details}</div>
            )}
          </div>
        )}

        <div className="space-y-4">
          {isGuest && guest && (
            <div className="text-sm text-gray-700 bg-gray-50 border border-gray-100 rounded-md p-3">
              <p className="font-medium text-gray-900">{guest.name}</p>
              <p>{guest.phone} · {guest.email}</p>
              <p>{orderData?.address?.street}, {orderData?.address?.city}, {orderData?.address?.state} - {orderData?.address?.pincode}</p>
            </div>
          )}

          <div className="mb-2">
            <h3 className="text-lg font-medium text-gray-900 mb-1">Payment Method</h3>
            <p className="text-gray-700">Pay Online (UPI, cards, net banking)</p>
          </div>

          <div className="border-t border-gray-200 pt-4">
            <h3 className="text-lg font-medium text-gray-900">Order Summary</h3>
            <div className="mt-4 space-y-2">
              {cart.map((item) => (
                <div key={item._id} className="flex justify-between">
                  <span>{item.product.name} ({item.unit}) x {item.quantity}</span>
                  <span>₹{getVariantPrice(item.product, item.unit) * item.quantity}</span>
                </div>
              ))}
              <div className="border-t pt-2 space-y-1">
                <div className="flex justify-between text-sm text-gray-600">
                  <span>Subtotal</span>
                  <span>₹{orderDetails.subtotal}</span>
                </div>
                <div className="flex justify-between text-sm text-gray-600">
                  <span>Shipping</span>
                  <span className={orderDetails.shippingFee === 0 ? 'text-green-600 font-medium' : ''}>
                    {orderDetails.shippingFee === 0 ? 'FREE' : `₹${orderDetails.shippingFee}`}
                  </span>
                </div>
                <div className="flex justify-between font-semibold pt-1">
                  <span>Total</span>
                  <span>₹{orderDetails.total}</span>
                </div>
              </div>
              <p className="text-xs text-gray-500 pt-2">{EXPECTED_DELIVERY_TEXT}</p>
            </div>
          </div>

          <button
            onClick={handlePayment}
            disabled={loading}
            className={`w-full py-2 px-4 border border-transparent rounded-md shadow-sm text-white focus:outline-none focus:ring-2 focus:ring-offset-2 ${loading ? 'opacity-50 cursor-not-allowed' : ''}`}
            style={{backgroundColor: '#98A869'}}
          >
            {loading ? 'Processing...' : 'Pay Online'}
          </button>
        </div>
      </div>
    </div>
  );
};

export default Payment;
