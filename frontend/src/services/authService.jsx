// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: MIT-0

/**
 * Auth Service — Cognito User Pool authentication.
 *
 * Handles sign-in, sign-up, email confirmation, and token management.
 */

import {
  CognitoUserPool,
  CognitoUser,
  AuthenticationDetails,
  CognitoUserAttribute,
} from 'amazon-cognito-identity-js';

const POOL_DATA = {
  UserPoolId: import.meta.env.VITE_USER_POOL_ID || '',
  ClientId: import.meta.env.VITE_USER_POOL_CLIENT_ID || '',
};

let userPool = null;

function getPool() {
  if (!userPool) {
    if (!POOL_DATA.UserPoolId || !POOL_DATA.ClientId) {
      throw new Error(
        'Cognito not configured. Set REACT_APP_USER_POOL_ID and REACT_APP_USER_POOL_CLIENT_ID in .env'
      );
    }
    userPool = new CognitoUserPool(POOL_DATA);
  }
  return userPool;
}

/** Sign in with email + password. Returns the session on success. */
export function signIn(email, password) {
  return new Promise((resolve, reject) => {
    const user = new CognitoUser({ Username: email, Pool: getPool() });
    const authDetails = new AuthenticationDetails({
      Username: email,
      Password: password,
    });

    user.authenticateUser(authDetails, {
      onSuccess: (session) => resolve(session),
      onFailure: (err) => reject(err),
      newPasswordRequired: (userAttributes) => {
        // First-time admin-created users must set a new password
        delete userAttributes.email_verified;
        delete userAttributes.email;
        reject({
          code: 'NewPasswordRequired',
          message: 'New password required',
          user,
          userAttributes,
        });
      },
    });
  });
}

/** Sign up a new user with email + password. */
export function signUp(email, password) {
  return new Promise((resolve, reject) => {
    const attributes = [
      new CognitoUserAttribute({ Name: 'email', Value: email }),
    ];

    getPool().signUp(email, password, attributes, null, (err, result) => {
      if (err) return reject(err);
      resolve(result);
    });
  });
}

/** Confirm sign-up with the verification code sent to email. */
export function confirmSignUp(email, code) {
  return new Promise((resolve, reject) => {
    const user = new CognitoUser({ Username: email, Pool: getPool() });
    user.confirmRegistration(code, true, (err, result) => {
      if (err) return reject(err);
      resolve(result);
    });
  });
}

/** Resend the confirmation code. */
export function resendConfirmationCode(email) {
  return new Promise((resolve, reject) => {
    const user = new CognitoUser({ Username: email, Pool: getPool() });
    user.resendConfirmationCode((err, result) => {
      if (err) return reject(err);
      resolve(result);
    });
  });
}

/** Get the current authenticated user's ID token (JWT), or null. */
export function getIdToken() {
  const user = getPool().getCurrentUser();
  if (!user) return null;

  return new Promise((resolve) => {
    user.getSession((err, session) => {
      if (err || !session?.isValid()) return resolve(null);
      resolve(session.getIdToken().getJwtToken());
    });
  });
}

/** Check if a user is currently authenticated. */
export function getCurrentUser() {
  return getPool().getCurrentUser();
}

/** Sign out the current user. */
export function signOut() {
  const user = getPool().getCurrentUser();
  if (user) user.signOut();
}
