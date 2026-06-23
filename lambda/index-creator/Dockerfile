FROM public.ecr.aws/lambda/python:3.12-arm64

# Copy requirements and install
COPY requirements.txt ${LAMBDA_TASK_ROOT}
RUN pip install -r requirements.txt --target ${LAMBDA_TASK_ROOT}

# Copy function code
COPY index.py ${LAMBDA_TASK_ROOT}

CMD ["index.lambda_handler"]