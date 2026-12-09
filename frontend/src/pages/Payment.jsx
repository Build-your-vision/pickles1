import React, { useState, useEffect } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { useCart, getVariantPrice } from '../context/CartContext';
import { useAuth } from '../context/AuthContext';
import apiService from '../api/apiService';
import { toast } from 'react-hot-toast';
import { calculateShippingFee } from '../utils/shipping';

const Payment = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const { cart, clearCart } = useCart();
  const { user } = useAuth();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [deliveryOTP, setDeliveryOTP] = useState(null);
  const [orderDetails, setOrderDetails] = useState(null);
  const [selectedPaymentMethod, setSelectedPaymentMethod] = useState('online'); // Default to Pay Online

  useEffect(() => {
    const subtotal = cart.reduce((sum, item) => sum + (getVariantPrice(item.product, item.unit) * item.quantity), 0);
    const shippingFee = cart.length === 0 ? 0 : calculateShippingFee(subtotal, location.state?.orderData?.address?.state);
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
  }, [cart, location.state]);

  const loadRazorpayScript = () => {
    return new Promise((resolve) => {
      const script = document.createElement('script');
      script.src = 'https://checkout.razorpay.com/v1/checkout.js';
      script.onload = () => resolve(true);
      script.onerror = () => resolve(false);
      document.body.appendChild(script);
    });
  };

  // The browser only says WHAT is being bought. The server looks up prices, adds shipping and decides the amount.
  const buildOrderRequest = () => ({
    items: orderDetails.items.map(({ product, unit, quantity }) => ({ product, unit, quantity })),
    address: location.state?.orderData?.address,
    deliveryDate: location.state?.orderData?.deliveryDate,
    deliveryTime: location.state?.orderData?.deliveryTime,
  });

  const handlePayment = async () => {
    try {
      if (!orderDetails || !orderDetails.items?.length) {
        toast.error('No items in cart');
        return;
      }

      setLoading(true);
      setError(null);
      const orderRequest = buildOrderRequest();

      if (selectedPaymentMethod === 'online') {
        // Step 1: the server prices the cart, reserves stock and creates the Razorpay order.
        const created = await apiService.post('/payment/create-order', orderRequest);
        if (!created.data || !created.data.orderId) {
          throw new Error('Failed to start the payment');
        }

        // Step 2: load Razorpay
        const scriptLoaded = await loadRazorpayScript();
        if (!scriptLoaded) {
          throw new Error('Failed to load Razorpay script');
        }

        // Step 3: open the payment window
        const options = {
          key: created.data.keyId,
          amount: created.data.amount,
          currency: created.data.currency,
          name: 'Amanspices',
          description: 'Payment for your order',
          order_id: created.data.orderId,
          handler: async function (response) {
            try {
              // Step 4: the server checks the payment with Razorpay and confirms the order.
              const verifyResponse = await apiService.post('/payment/verify-payment', {
                razorpay_order_id: response.razorpay_order_id,
                razorpay_payment_id: response.razorpay_payment_id,
                razorpay_signature: response.razorpay_signature
              });

              if (!verifyResponse.data.success) {
                throw new Error(verifyResponse.data.error || 'Payment verification failed');
              }
              toast.success('Payment successful!');
              await clearCart();
              navigate('/orders', {
                state: {
                  orderId: verifyResponse.data.order._id,
                  userDetails: user,
                  orderSummary: orderDetails
                }
              });
            } catch (err) {
              console.error('Payment verification error:', err);
              const errorMessage = err.response?.data?.error || err.message || 'Payment verification failed';
              toast.error(errorMessage);
              setError({
                message: errorMessage,
                details: 'If money was deducted, your order will be confirmed automatically within a few minutes.'
              });
            }
          },
          prefill: {
            name: user?.name,
            email: user?.email,
            contact: user?.phone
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
      } else if (selectedPaymentMethod === 'cod') {
        // Cash on delivery: the server creates the order as unpaid.
        const response = await apiService.post('/orders', orderRequest);

        if (response.data.success) {
          toast.success('Order placed successfully (Cash on Delivery)!');
          await clearCart();
          navigate('/orders', { state: { orderId: response.data.order._id } });
        } else {
          throw new Error(response.data.message || 'Failed to place COD order');
        }
      } else {
        toast.error('Please select a payment method.');
      }
    } catch (error) {
      console.error('Payment error:', error);
      const message = error.response?.data?.error || error.message || 'Payment failed';
      if (error.response?.data?.code === 'EMAIL_NOT_VERIFIED') {
        apiService.post('/auth/resend-verification').catch(() => {});
      }
      setError(message);
      toast.error(message);
    } finally {
      setLoading(false);
    }
  };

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

        {deliveryOTP && (
          <div className="bg-green-50 text-green-600 p-4 rounded-md mb-4">
            <p className="font-semibold">Delivery OTP: {deliveryOTP}</p>
            <p className="text-sm mt-2">Please keep this OTP handy for delivery verification.</p>
          </div>
        )}

        <div className="space-y-4">
          {/* Payment Method Selection */}
          <div className="mb-6">
            <h3 className="text-lg font-medium text-gray-900 mb-3">Choose Payment Method</h3>
            <div className="flex items-center space-x-6">
              <label className="inline-flex items-center">
                <input
                  type="radio"
                  className="form-radio text-primary-600 h-5 w-5"
                  name="paymentMethod"
                  value="online"
                  checked={selectedPaymentMethod === 'online'}
                  onChange={() => setSelectedPaymentMethod('online')}
                />
                <span className="ml-2 text-gray-700">Pay Online</span>
              </label>
              <label className="inline-flex items-center">
                <input
                  type="radio"
                  className="form-radio text-primary-600 h-5 w-5"
                  name="paymentMethod"
                  value="cod"
                  checked={selectedPaymentMethod === 'cod'}
                  onChange={() => setSelectedPaymentMethod('cod')}
                />
                <span className="ml-2 text-gray-700">Cash on Delivery</span>
              </label>
            </div>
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
            </div>
          </div>

          <button
            onClick={handlePayment}
            disabled={loading}
            className={`w-full py-2 px-4 border border-transparent rounded-md shadow-sm text-white focus:outline-none focus:ring-2 focus:ring-offset-2 ${loading ? 'opacity-50 cursor-not-allowed' : ''}`}
            style={{backgroundColor: '#98A869'}}
          >
            {loading ? 'Processing...' : selectedPaymentMethod === 'online' ? 'Pay Online' : 'Place Order'}
          </button>
        </div>
      </div>
    </div>
  );
};

export default Payment;