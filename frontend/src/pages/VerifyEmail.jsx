import React, { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import apiService from '../api/apiService';

// Opened from the link in the sign-up e-mail: confirms the address with the server.
const VerifyEmail = () => {
  const [params] = useSearchParams();
  const [state, setState] = useState({ status: 'loading', message: '' });

  useEffect(() => {
    const token = params.get('token');
    if (!token) {
      setState({ status: 'error', message: 'This link is incomplete.' });
      return;
    }
    apiService
      .post('/auth/verify-email', { token })
      .then((res) => setState({ status: 'ok', message: res.data.message }))
      .catch((err) =>
        setState({ status: 'error', message: err.response?.data?.error || 'Something went wrong. Please try again.' })
      );
  }, [params]);

  return (
    <div className="min-h-screen flex items-center justify-center px-4 bg-white">
      <div className="max-w-md w-full text-center rounded-lg shadow-md p-8">
        <h1 className="text-2xl font-bold mb-4">
          {state.status === 'loading' ? 'Confirming your email…' : state.status === 'ok' ? 'Email confirmed' : 'Link problem'}
        </h1>
        {state.message && <p className="text-gray-600 mb-6">{state.message}</p>}
        <Link to={state.status === 'ok' ? '/products' : '/login'} className="inline-block px-6 py-2 rounded bg-green-600 text-white font-semibold">
          {state.status === 'ok' ? 'Start shopping' : 'Go to login'}
        </Link>
      </div>
    </div>
  );
};

export default VerifyEmail;
